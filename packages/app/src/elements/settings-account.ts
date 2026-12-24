import "./drawer";
import "./randomart";
import "./button";
import "./scroller";
import { css, html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { customElement, query } from "lit/decorators.js";
import { shared } from "../styles";
import { app, router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { prompt, confirm, alert } from "../lib/dialog";
import { Input } from "./input";
import { Routing } from "../mixins/routing";

@customElement("pl-settings-account")
export class SettingsAccount extends Routing(StateMixin(LitElement)) {
    routePattern = /^settings\/account/;

    get hasChanges() {
        return (
            !!app.account &&
            this._nameInput &&
            (app.account.name !== this._nameInput.value || app.account.email !== this._emailInput.value)
        );
    }

    @query("#nameInput")
    private _nameInput: Input;

    @query("#emailInput")
    private _emailInput: Input;

    private async _updateNameAndEmail() {
        if (!this._emailInput.reportValidity()) {
            return;
        }

        if (this._emailInput.value !== app.account!.email) {
            let message = $l(
                "Are you sure you want to change your email address to {0}? Please enter your master password to continue.",
                this._emailInput.value
            );

            if (app.orgs.some((org) => !org.isOwner(app.account!))) {
                message +=
                    " " +
                    $l(
                        "WARNING: You'll be suspended from any organizations you're not an owner of " +
                            "and will lose access to any shared vaults of that organization until " +
                            "the organization owner unsuspends you."
                    );
            }

            const confirmed = await prompt(message, {
                title: $l("Change Email Address"),
                label: $l("Enter Master Password"),
                placeholder: $l("Enter master password"),
                type: "password",
                confirmLabel: $l("Continue"),
                validate: async (pwd) => {
                    try {
                        await app.account!.unlock(pwd);
                    } catch (e) {
                        throw $l("Wrong password! Please try again!");
                    }

                    return pwd;
                },
            });

            if (!confirmed) {
                return;
            }

            try {
                await app.changeEmail(this._emailInput.value);
                await alert($l("Your email address has been changed successfully!"), {
                    type: "success",
                    title: "Change Email Address",
                });
            } catch (e) {
                await alert(e.message, { title: $l("Couldn’t Change Email"), type: "warning" });
            }
        }
        if (this._nameInput.value !== app.account!.name) {
            try {
                await app.updateAccount(async (account) => (account.name = this._nameInput.value));
            } catch (e) {
                alert(e.message, { title: $l("Couldn’t Save Display Name"), type: "warning" });
            }
        }
    }

    private _resetNameAndEmail() {
        this._nameInput.value = app.account?.name || "";
        this._emailInput.value = app.account?.email || "";
        this.requestUpdate();
    }

    static styles = [
        shared,
        css`
            pl-fingerprint {
                width: 3em;
                height: 3em;
                border-radius: 100%;
                border: solid 1px var(--border-color);
            }
        `,
    ];

    private async _logout() {
        const confirmed = await confirm($l("Do you really want to log out?"), $l("Log Out"), $l("Cancel"), {
            title: $l("Log Out"),
            icon: "logout",
        });
        if (confirmed) {
            await app.logout();
            router.go("login");
        }
    }

    private async _deleteAccount() {
        const success = await prompt($l("Please enter your master password to proceed."), {
            title: $l("Delete Account"),
            label: $l("Enter Master Password"),
            placeholder: $l("Enter master password"),
            type: "password",
            validate: async (pwd) => {
                try {
                    await app.account!.unlock(pwd);
                } catch (e) {
                    throw $l("Wrong password! Please try again!");
                }

                return pwd;
            },
        });

        if (!success) {
            return;
        }

        const ownedOrgs = app.orgs.filter((org) => org.isOwner(app.account!));

        const deleted = await prompt(
            html`
                <div>
                    ${$l(
                        "Are you sure you want to delete this account? " +
                            "All associated vaults and the data within them will be lost and any active subscriptions will be canceled immediately. " +
                            "This action can not be undone!"
                    )}
                </div>
                ${ownedOrgs.length
                    ? html`
                          <div class="padded top-margined negative highlighted box">
                              <strong>WARNING:</strong> ${$l(
                                  "The following organizations are owned by you and will be deleted along with your account:"
                              )}
                              <strong>${ownedOrgs.map((org) => org.name).join(", ")}</strong>
                          </div>
                      `
                    : ""}
            `,
            {
                type: "destructive",
                title: $l("Delete Account"),
                confirmLabel: $l("Delete"),
                placeholder: $l("Type 'DELETE' to confirm"),
                validate: async (val) => {
                    if (val !== "DELETE") {
                        throw $l("Type 'DELETE' to confirm");
                    }

                    try {
                        await app.deleteAccount();
                    } catch (e) {
                        throw e.message || $l("Something went wrong. Please try again later!");
                    }

                    return val;
                },
            }
        );

        if (deleted) {
            router.go("");
        }
    }

    render() {
        if (!app.account) {
            return;
        }
        return html`
            <div class="fullbleed vertical layout stretch background">
                <header class="padded center-aligning horizontal layout">
                    <pl-button class="transparent back-button" @click=${() => router.go("settings")}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>
                    <div
                        class="header-title settings-title half-margined stretch horizontal spacing center-aligning layout"
                    >
                        <pl-icon icon="user" class="wide-only"></pl-icon>
                        <div class="stretch ellipsis">${$l("Account")}</div>
                    </div>
                </header>

                <pl-scroller class="stretch settings-content">
                    <div>
                        <section class="vertically-margined">
                            <h2 class="padded uppercase semibold section-title">${$l("Profile")}</h2>
                            <div class="vertical double-spacing layout">
                                <pl-input
                                    id="emailInput"
                                    .label=${$l("Email")}
                                    .placeholder=${$l("Enter Email Address")}
                                    .value=${app.account.email}
                                    @input=${() => this.requestUpdate()}
                                    type="email"
                                    ?disabled=${app.getAccountFeatures().changeEmail.disabled}
                                    @enter=${this._updateNameAndEmail}
                                ></pl-input>

                                <pl-input
                                    id="nameInput"
                                    .label=${$l("Display Name")}
                                    .placeholder=${$l("Enter display name")}
                                    .value=${app.account.name}
                                    @input=${() => this.requestUpdate()}
                                    @enter=${this._updateNameAndEmail}
                                ></pl-input>
                            </div>

                            <pl-drawer .collapsed=${!this.hasChanges}>
                                <div class="horizontal top-padded spacing evenly stretching layout">
                                    <pl-button class="primary" @click=${this._updateNameAndEmail}
                                        >${$l("Save")}</pl-button
                                    >
                                    <pl-button @click=${this._resetNameAndEmail}>${$l("Cancel")}</pl-button>
                                </div>
                            </pl-drawer>
                        </section>

                        <section class="vertically-margined">
                            <h2 class="padded uppercase semibold section-title">${$l("Account Actions")}</h2>
                            <div class="vertical spacing layout">
                                <pl-button @click=${() => this._logout()}>
                                    <pl-icon icon="logout" class="right-margined"></pl-icon>
                                    ${$l("Log Out")}
                                </pl-button>
                                <pl-button @click=${() => this._deleteAccount()} class="negative">
                                    <pl-icon icon="delete" class="right-margined"></pl-icon>
                                    ${$l("Delete Account")}
                                </pl-button>
                            </div>
                        </section>
                    </div>
                </pl-scroller>
            </div>
        `;
    }
}
