import "./scroller";
import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { OrgMemberStatus } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { alert, prompt, confirm } from "../lib/dialog";
import { app } from "../globals";
import { shared } from "../styles";
import { Button } from "./button";
import "./list";
import "./icon";

import { customElement, property, query, state } from "lit/decorators.js";
import { html, LitElement } from "lit";
import "./drawer";
import "./toggle-button";
import { setClipboard } from "../lib/clipboard";
import { live } from "lit/directives/live.js";
import { checkFeatureDisabled } from "../lib/provisioning";

@customElement("pl-org-settings")
export class OrgSettingsView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/settings/;

    @property()
    orgId: string = "";

    @property() backPath: string;

    @query("#rotateKeysButton")
    private _rotateKeysButton: Button;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    @state()
    private _directory?: DirectorySettings;

    @state()
    private _directoryBusy = false;

    private _directoryRequest = 0;

    private get _canManageDirectory() {
        const account = app.account;
        const org = this._org;
        return (
            this.isConnected &&
            this.active &&
            !app.state.locked &&
            account &&
            org?.isOwner(account) &&
            org.getMember(account)?.status === OrgMemberStatus.Active &&
            app.authInfo?.serverCapabilities.includes("directorySettings")
        );
    }

    handleRoute([orgId]: [string]) {
        this.orgId = orgId;
        if (!this._org?.isOwner(this.app.account!)) {
            this.redirect("");
        }
    }

    protected willUpdate(changes: Map<string, unknown>) {
        if (changes.has("orgId") || !this._canManageDirectory) {
            this._clearDirectory();
        }
        if (this._canManageDirectory && !this._directory && !this._directoryBusy && !this._directoryError) {
            void this._loadDirectory();
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._clearDirectory();
    }

    private _directoryError = false;

    private _clearDirectory() {
        this._directoryRequest++;
        this._directory = undefined;
        this._directoryBusy = false;
        this._directoryError = false;
    }

    private _loadDirectory() {
        return this._runDirectoryAction((id) => app.api.getDirectorySettings(id));
    }

    private async _runDirectoryAction(action: (id: string) => Promise<DirectorySettings>) {
        if (this._directoryBusy || !this._canManageDirectory) return;
        const id = this.orgId;
        const request = ++this._directoryRequest;
        this._directoryBusy = true;
        this._directoryError = false;
        try {
            const result = await action(id);
            if (request === this._directoryRequest && this._canManageDirectory && id === this.orgId) {
                this._directory = result;
            }
        } catch (error) {
            if (request === this._directoryRequest) {
                this._directory = undefined;
                this._directoryError = true;
                await alert(error.message || $l("Something Went Wrong"), { type: "warning" });
            }
        } finally {
            if (request === this._directoryRequest) this._directoryBusy = false;
        }
    }

    private async _deleteOrg() {
        const deleted = await prompt(
            $l(
                "Are you sure you want to delete this Space? " +
                    "All associated vaults and the data within them will be lost! " +
                    "This action can not be undone."
            ),
            {
                type: "destructive",
                title: $l("Delete Space"),
                confirmLabel: $l("Delete"),
                placeholder: $l("Type 'DELETE' to confirm"),
                validate: async (val) => {
                    if (val !== "DELETE") {
                        throw $l("Type 'DELETE' to confirm");
                    }

                    await app.deleteOrg(this._org!.id);

                    return val;
                },
            }
        );

        if (deleted) {
            this.go("");
            alert($l("Space deleted successfully."), { type: "success", title: $l("Delete Space") });
        }
    }

    private async _changeName() {
        await prompt("", {
            title: $l("Rename Space"),
            confirmLabel: $l("Save"),
            label: $l("Company Name"),
            placeholder: $l("Enter company name"),
            value: this._org!.name,
            validate: async (name) => {
                if (!name) {
                    throw $l("Please enter a name!");
                }

                await app.updateOrg(this._org!.id, async (org) => (org.name = name));

                return name;
            },
        });
    }

    private async _rotateKeys() {
        if (this._rotateKeysButton.state === "loading") {
            return;
        }

        const confirmed = await confirm(
            $l(
                "Do you want to rotate this Space's cryptographic keys? All Space " +
                    "memberships will have to be reconfirmed but no data will be lost."
            ),
            $l("Confirm"),
            $l("Cancel"),
            { title: $l("Rotate Space Keys"), icon: "key" }
        );

        if (!confirmed) {
            return;
        }

        this._rotateKeysButton.start();

        try {
            await app.rotateOrgKeys(this._org!);
            this._rotateKeysButton.success();
            alert(
                $l(
                    "The Space's cryptographic keys have been rotated successfully and " +
                        "membership confirmation requests for all members have been sent out."
                ),
                { title: $l("Space Keys Rotated"), type: "success" }
            );
        } catch (e) {
            this._rotateKeysButton.fail();
            alert(e.message || $l("Something went wrong. Please try again later!"), {
                title: $l("Key Rotation Failed"),
                type: "warning",
            });
        }
    }

    private async _toggleDirectorySync(e: CustomEvent<{ value: boolean }>) {
        const enable = e.detail.value;
        const id = this.orgId;
        this.requestUpdate();
        if (this._directoryBusy || (enable && checkFeatureDisabled(app.getOrgFeatures(this._org!).directorySync, true)))
            return;
        const confirmed = await confirm(
            enable
                ? $l(
                      "Do you want to enable Directory Sync via SCIM for this Space? You will be given a unique URL to provide to your Active Directory or LDAP server for synchronizing and provisioning members."
                  )
                : $l(
                      "Do you want to disable Directory Sync? Your members will no longer be automatically synchronized and provisioned."
                  ),
            $l("Confirm"),
            $l("Cancel"),
            { title: enable ? $l("Enable Directory Sync") : $l("Disable Directory Sync"), icon: "refresh" }
        );
        if (!confirmed || id !== this.orgId) return;
        await this._runDirectoryAction(async (orgId) => {
            if (enable) return app.api.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId }));
            await app.api.disableDirectorySync(orgId);
            return new DirectorySettings();
        });
    }

    private async _rotateDirectoryToken() {
        const id = this.orgId;
        if (
            !this._directoryBusy &&
            (await confirm(
                $l(
                    "The current SCIM token will stop working immediately. Update your identity provider with the new token to resume synchronization."
                ),
                $l("Rotate SCIM Token"),
                $l("Cancel"),
                { type: "destructive" }
            )) &&
            id === this.orgId
        ) {
            await this._runDirectoryAction((orgId) => app.api.rotateDirectoryToken(orgId));
        }
    }

    static styles = [shared];

    render() {
        const org = this._org;
        if (!org) {
            return;
        }

        const showBilling =
            this.app.account && org.isOwner(this.app.account) && this.app.getAccountProvisioning().billingPage;

        return html`
            <div class="fullbleed vertical layout background">
                <header class="padded center-aligning horizontal layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(this.backPath)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>
                    <div
                        class="header-title settings-title half-margined stretch horizontal spacing center-aligning layout"
                    >
                        <pl-icon icon="settings"></pl-icon>
                        <div class="ellipsis">${$l("Settings")}</div>
                    </div>
                </header>

                <pl-scroller class="stretch settings-content">
                    <div class="vertical spacing layout vertically-padded">
                        ${this._renderDirectorySettings()}

                        <section class="vertically-margined">
                            <h2 class="padded uppercase semibold section-title">${$l("Security")}</h2>

                            <pl-button id="rotateKeysButton" @click=${this._rotateKeys}>
                                ${$l("Rotate Cryptographic Keys")}
                            </pl-button>
                        </section>

                        ${showBilling
                            ? html`
                                  <section class="vertically-margined">
                                      <h2 class="padded uppercase semibold section-title">${$l("Billing")}</h2>
                                      <pl-button @click=${() => this.go("settings/billing")}>
                                          ${$l("Manage Billing")}
                                      </pl-button>
                                  </section>
                              `
                            : ""}

                        <section class="vertically-margined">
                            <h2 class="padded uppercase semibold section-title">${$l("More")}</h2>

                            <div class="vertical spacing layout">
                                <pl-button @click=${this._changeName}> ${$l("Change Space Name")} </pl-button>
                                <pl-button class="negative" @click=${this._deleteOrg}>
                                    ${$l("Delete Space")}
                                </pl-button>
                            </div>
                        </section>
                    </div>
                </pl-scroller>
            </div>
        `;
    }

    private _renderDirectorySettings() {
        if (!this._canManageDirectory) return;
        if (this._directoryError) {
            return html`<section class="vertically-margined">
                <h2 class="padded uppercase semibold section-title">${$l("Directory Sync")}</h2>
                <pl-button @click=${this._loadDirectory}>${$l("Retry")}</pl-button>
            </section>`;
        }
        if (!this._directory) return;
        const { enabled: syncEnabled, url: scimUrl, secretToken: scimSecretToken } = this._directory;
        const feature = app.getOrgFeatures(this._org!).directorySync;
        if (feature.hidden && !syncEnabled) return;

        return html`
            <div class="vertical spacing layout fill-horizontally">
                <section class="vertically-margined">
                    <h2 class="padded uppercase semibold section-title">${$l("Directory Sync")}</h2>
                    <div class="vertical spacing layout">
                        <pl-toggle-button
                            .active=${live(syncEnabled)}
                            .label=${$l("Enable Directory Sync")}
                            reverse
                            @change=${this._toggleDirectorySync}
                        >
                        </pl-toggle-button>

                        ${scimSecretToken
                            ? html`<pl-drawer .collapsed=${!syncEnabled}>
                                  <div class="box">
                                      <div
                                          class="padded click hover"
                                          @click=${() => setClipboard(scimUrl, $l("SCIM Tenant Url"))}
                                      >
                                          <div class="half-padded">
                                              <div class="tiny blue highlighted">${$l("Tenant URL")}</div>
                                              <div class="small">
                                                  <code>${scimUrl}</code>
                                              </div>
                                          </div>
                                      </div>

                                      <div
                                          class="padded border-top click hover"
                                          @click=${() => setClipboard(scimSecretToken, $l("SCIM Secret Token"))}
                                      >
                                          <div class="half-padded">
                                              <div class="tiny blue highlighted">${$l("Secret Token")}</div>
                                              <div class="small">
                                                  <code>${scimSecretToken}</code>
                                              </div>
                                          </div>
                                      </div>
                                  </div>
                                  ${!feature.disabled
                                      ? html`<pl-button
                                            .disabled=${this._directoryBusy}
                                            @click=${this._rotateDirectoryToken}
                                            >${$l("Rotate SCIM Token")}</pl-button
                                        >`
                                      : ""}
                              </pl-drawer>`
                            : ""}
                    </div>
                </section>
            </div>
        `;
    }
}
