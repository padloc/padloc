import { translate as $l } from "@padloc/locale/src/translate";
import { html, LitElement, nothing } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import { app } from "../globals";
import { alert, prompt, confirm } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { shared } from "../styles";
import { Button } from "./button";
import "./directory-settings";
import "./icon";
import "./scroller";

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

    handleRoute([orgId]: [string]) {
        this.orgId = orgId;
        if (!this._org?.isOwner(this.app.account!)) {
            this.redirect("");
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
                        ${this.active
                            ? html`<pl-directory-settings .orgId=${org.id}></pl-directory-settings>`
                            : nothing}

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
}
