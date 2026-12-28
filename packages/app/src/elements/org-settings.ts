import "./scroller";
import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import { translate as $l } from "@padloc/locale/src/translate";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { alert, prompt, confirm } from "../lib/dialog";
import { app } from "../globals";
import { mixins, shared } from "../styles";
import { Button } from "./button";
import { Popover } from "./popover";
import "./list";
import "./icon";
import "./popover";

import { customElement, property, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";
import "./drawer";
import "./toggle-button";
import { formatDateTime } from "../lib/util";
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

    @query(".directory-errors")
    private _directoryErrors?: Popover;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    @state()
    private _directory?: DirectorySettings;

    @state()
    private _directoryBusy = false;

    @state()
    private _showDirectoryToken = false;

    private _directoryRequest = 0;
    private _directoryRevision?: string;
    private _directoryLastSync?: Date;

    private get _canManageDirectory() {
        const account = app.account;
        // Owners can still inspect and disable a saved connection after the provider is removed.
        return this.isConnected && this.active && !app.state.locked && account && this._org?.isActiveOwner(account);
    }

    private get _directoryFeature() {
        const info = app.authInfo;
        if (!info?.supportsDirectorySync) return;
        const policy = info.provisioning?.orgs.find((entry) => entry.orgId === this.orgId);
        if (policy?.status !== ProvisioningStatus.Active || policy.features.directorySync.hidden) return;
        return policy.features.directorySync;
    }

    handleRoute([orgId]: [string]) {
        this.orgId = orgId;
        if (!this._org?.isOwner(this.app.account!)) {
            this.redirect("");
        }
    }

    private _back() {
        const { history } = this.router;
        const previous = history[history.length - 2];
        if (previous === "settings" || previous?.startsWith("settings/")) {
            this.router.back();
        } else {
            this.go(this.backPath);
        }
    }

    protected willUpdate(changes: Map<string, unknown>) {
        if (changes.has("orgId") || !this._canManageDirectory) {
            this._clearDirectory();
        }
        // Directory activity can change without a new Space revision.
        const stale =
            this._directoryRevision !== this._org?.revision || this._directoryLastSync !== app.state.stats.lastSync;
        if (this._canManageDirectory && (!this._directory || stale) && !this._directoryBusy && !this._directoryError) {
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
        this._showDirectoryToken = false;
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
        this._directoryRevision = this._org?.revision;
        this._directoryLastSync = app.state.stats.lastSync;
        this._directoryBusy = true;
        this._directoryError = false;
        try {
            const result = await action(id);
            if (request === this._directoryRequest && this._canManageDirectory && id === this.orgId) {
                if (result.secretToken !== this._directory?.secretToken) this._showDirectoryToken = false;
                this._directory = result;
            }
        } catch (error) {
            if (request === this._directoryRequest) {
                this._showDirectoryToken = false;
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

    private async _toggleDirectorySync(enable: boolean) {
        const id = this.orgId;
        this.requestUpdate();
        const feature = this._directoryFeature;
        if (this._directoryBusy || (enable && (!feature || checkFeatureDisabled(feature, true)))) return;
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
        if (!confirmed || id !== this.orgId || (enable && this._directoryFeature?.disabled !== false)) return;
        await this._runDirectoryAction(async (orgId) => {
            let settings = new DirectorySettings();
            if (enable) settings = await app.api.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId }));
            else await app.api.disableDirectorySync(orgId);
            await app.fetchOrg({ id: orgId });
            return settings;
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
            id === this.orgId &&
            this._directoryFeature?.disabled === false &&
            this._directory?.canRotate
        ) {
            await this._runDirectoryAction((orgId) => app.api.rotateDirectoryToken(orgId));
        }
    }

    static styles = [
        shared,
        css`
            .directory-label {
                ${mixins.inputLabel}
                padding-inline: 0;
            }

            .directory-errors {
                box-sizing: border-box;
                width: max-content;
                max-width: min(23em, calc(100vw - 3em));
                overflow: auto;
                overflow-wrap: anywhere;
            }

            .directory-errors li {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr);
                column-gap: var(--spacing);
                align-items: center;
            }

            .directory-errors li > div {
                grid-column: 2;
            }

            .directory-errors li + li {
                border-top: 1px solid var(--border-color);
            }

            code {
                display: block;
                overflow-wrap: anywhere;
                white-space: normal;
                user-select: text;
            }
        `,
    ];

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
                    <pl-button class="transparent back-button" @click=${this._back}>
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

    private _renderDirectoryField(label: string, value: string, { secret = false, canRotate = false } = {}) {
        const copyLabel = $l("Copy {0}", label);
        const masked = secret && !this._showDirectoryToken;
        const toggleLabel = masked ? $l("Show secret token") : $l("Hide secret token");
        return html`<div class="vertically-padded half-spacing center-aligning horizontal layout">
            <div class="stretch collapse horizontally-padded">
                <div class="tiny directory-label">${label}</div>
                <code class="small">${masked ? "••••••••••••" : value}</code>
            </div>
            ${secret && canRotate
                ? html`<pl-button
                      class="transparent round slim"
                      .label=${$l("Rotate SCIM Token")}
                      title=${$l("Rotate SCIM Token")}
                      ?disabled=${this._directoryBusy}
                      @click=${this._rotateDirectoryToken}
                  >
                      <pl-icon icon="refresh"></pl-icon>
                  </pl-button>`
                : ""}
            ${secret
                ? html`<pl-button
                      class="transparent round slim disable-toggle-styling"
                      .label=${toggleLabel}
                      title=${toggleLabel}
                      .toggled=${this._showDirectoryToken}
                      @click=${() => (this._showDirectoryToken = !this._showDirectoryToken)}
                  >
                      <pl-icon icon=${masked ? "show" : "hide"}></pl-icon>
                  </pl-button>`
                : ""}
            <pl-button
                class="transparent round slim"
                .label=${copyLabel}
                title=${copyLabel}
                @click=${() => setClipboard(value, label)}
            >
                <pl-icon icon="copy"></pl-icon>
            </pl-button>
        </div>`;
    }

    private _positionDirectoryErrors(event: MouseEvent) {
        const popover = this._directoryErrors;
        if (!popover) return;
        // The settings pane can end above the viewport on mobile.
        const pane = this.getBoundingClientRect();
        const button = (event.currentTarget as HTMLElement).getBoundingClientRect();
        const above = button.top - pane.top;
        const below = pane.bottom - button.bottom;
        popover.alignment = below >= above ? "bottom-left" : "top-left";
        popover.style.maxHeight = `calc(${Math.max(above, below)}px - 2 * var(--spacing))`;
        popover.scrollTop = 0;
    }

    private _renderDirectoryActivity({ lastUpdate, recentErrors }: DirectorySettings) {
        const errorLabel = $l("Recent sync errors");
        return html`<div
            class="horizontal center-aligning layout"
            @keydown=${(event: KeyboardEvent) => {
                if (event.key === "Escape") this._directoryErrors?.hide();
            }}
        >
            <div class="padded stretch collapse">
                <div class="tiny directory-label">${$l("Last directory update")}</div>
                <div class="small" aria-live="polite">
                    ${lastUpdate ? formatDateTime(lastUpdate) : $l("No updates recorded")}
                </div>
            </div>
            ${recentErrors.length
                ? html`
                      <pl-button
                          class="transparent slim"
                          .label=${`${errorLabel} (${recentErrors.length})`}
                          title=${errorLabel}
                          @click=${this._positionDirectoryErrors}
                      >
                          <span class="negative highlighted horizontal half-spacing center-aligning layout">
                              <pl-icon icon="warning" aria-hidden="true"></pl-icon>
                              <span class="small semibold">${recentErrors.length}</span>
                          </span>
                      </pl-button>
                      <pl-popover class="directory-errors">
                          <h3 class="padded uppercase semibold section-title">${errorLabel}</h3>
                          <ul>
                              ${recentErrors.map(
                                  (error) => html`<li class="small padded">
                                      <pl-icon icon="warning" aria-hidden="true"></pl-icon>
                                      <time datetime=${error.time}>${formatDateTime(error.time)}</time>
                                      <div class="subtle">
                                          ${error.operation}${error.status ? ` · HTTP ${error.status}` : ""}
                                      </div>
                                      <div>${error.detail}</div>
                                  </li>`
                              )}
                          </ul>
                      </pl-popover>
                  `
                : ""}
        </div>`;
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
        const feature = this._directoryFeature;
        if (!feature && !syncEnabled) return;

        return html`
            <div class="vertical spacing layout fill-horizontally">
                <section class="vertically-margined">
                    <h2 class="padded uppercase semibold section-title">${$l("Directory Sync")}</h2>
                    <div class="vertical spacing layout">
                        ${feature
                            ? html`<pl-toggle-button
                                  .active=${live(syncEnabled)}
                                  .label=${$l("Enable Directory Sync")}
                                  reverse
                                  @change=${(e: CustomEvent<{ value: boolean }>) =>
                                      this._toggleDirectorySync(e.detail.value)}
                              ></pl-toggle-button>`
                            : html`<pl-button
                                  ?disabled=${this._directoryBusy}
                                  @click=${() => this._toggleDirectorySync(false)}
                              >
                                  ${$l("Disable Directory Sync")}
                              </pl-button>`}
                        ${syncEnabled ? this._renderDirectoryActivity(this._directory) : ""}
                        ${feature && scimSecretToken
                            ? html`<pl-drawer .collapsed=${!syncEnabled}>
                                  ${this._renderDirectoryField($l("Tenant URL"), scimUrl)}
                                  ${this._renderDirectoryField($l("Secret Token"), scimSecretToken, {
                                      secret: true,
                                      canRotate: this._directory.canRotate && !feature.disabled,
                                  })}
                              </pl-drawer>`
                            : ""}
                    </div>
                </section>
            </div>
        `;
    }
}
