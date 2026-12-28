import { translate as $l } from "@padloc/locale/src/translate";
import { app } from "../globals";
import { StateMixin } from "../mixins/state";
import { narrowWidth } from "../styles/config";
import { View } from "./view";
import "./icon";
import "./randomart";
import { Scroller } from "./scroller";
import "./scroller";
import "./button";
import "./list";
import { customElement, query, state } from "lit/decorators.js";
import { css, html } from "lit";
import "./select";
import { Routing } from "../mixins/routing";
import "./settings-security";
import "./settings-tools";
import "./settings-account";
import "./settings-display";
import "./settings-billing";
import "./settings-extension";
import "./settings-tags";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";

@customElement("pl-settings")
export class Settings extends StateMixin(Routing(View)) {
    readonly routePattern = /^settings(?:\/(\w+))?/;

    private readonly _pages = ["", "account", "security", "display", "tools", "billing", "extension", "tags"];

    @state()
    private _page?: string;

    @query(".menu > pl-scroller")
    private _menuScroller?: Scroller;

    private get _isWebExtension() {
        // Not very clean, but it'll do for now
        return this.app.state.device.description.includes("extension");
    }

    handleRoute([page]: [string]) {
        if (page && !this._pages.includes(page)) {
            this.redirect(`settings`);
            return;
        }

        if (!page && window.matchMedia(`(min-width: ${narrowWidth + 1}px)`).matches) {
            this.redirect("settings/security");
            return;
        }

        this._page = page;
        if (page === "security" && this._menuScroller?.scrollTop) {
            this._menuScroller.scrollImmediately(-this._menuScroller.scrollTop);
        }
    }

    shouldUpdate() {
        return !!app.account;
    }

    static styles = [
        ...View.styles,
        css`
            .menu > pl-scroller {
                /* Only the inner list should scroll, not the wrapper around its shadows. */
                min-height: 0;
                overflow: clip;
            }

            nav {
                padding: var(--spacing);
            }

            .menu-item {
                --focus-outline-color: var(--accent, var(--color-highlight));
            }

            .pane {
                --pane-left-width: 20em;
            }
        `,
    ];

    render() {
        const ownedSpaces = app.orgs.filter((org) => org.isActiveOwner(app.account!));
        return html`
            <div class="fullbleed pane layout ${this._page ? "open" : ""}">
                <div class="vertical layout menu">
                    <header class="padded spacing center-aligning horizontal layout">
                        <pl-button
                            class="transparent skinny menu-button header-title"
                            @click=${() =>
                                this.dispatchEvent(new CustomEvent("toggle-menu", { composed: true, bubbles: true }))}
                        >
                            <div class="half-margined horizontal spacing center-aligning layout text-left-aligning">
                                <pl-icon icon="settings"></pl-icon>
                                <div class="stretch ellipsis">${$l("Settings")}</div>
                            </div>
                        </pl-button>
                    </header>
                    <pl-scroller class="stretch">
                        <nav>
                            <pl-list>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "security"}
                                    @click=${() => this.go("settings/security")}
                                >
                                    <pl-icon icon="lock"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Security")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "display"}
                                    @click=${() => this.go("settings/display")}
                                >
                                    <pl-icon icon="display"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Display")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "tags"}
                                    @click=${() => this.go("settings/tags")}
                                >
                                    <pl-icon icon="tags"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Tags")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "tools"}
                                    @click=${() => this.go("settings/tools")}
                                >
                                    <pl-icon icon="tools"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Tools")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "extension"}
                                    @click=${() => this.go("settings/extension")}
                                    ?hidden=${!this._isWebExtension}
                                >
                                    <pl-icon icon="extension"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Extension")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "account"}
                                    @click=${() => this.go("settings/account")}
                                >
                                    <pl-icon icon="user"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Account")}</div>
                                </div>
                                <div
                                    role="link"
                                    class="menu-item horizontal layout"
                                    aria-selected=${this._page === "billing"}
                                    @click=${() => this.go("settings/billing")}
                                    ?hidden=${!app.getAccountProvisioning().billingPage}
                                >
                                    <pl-icon icon="billing"></pl-icon>
                                    <div class="stretch ellipsis">${$l("Billing")}</div>
                                    ${app.getAccountProvisioning().status !== ProvisioningStatus.Active
                                        ? html` <pl-icon icon="warning" class="negative highlighted"></pl-icon> `
                                        : ""}
                                </div>
                            </pl-list>
                            ${ownedSpaces.length
                                ? html`<section class="vertically-margined">
                                      <h2 class="padded uppercase semibold section-title">${$l("Spaces")}</h2>
                                      <pl-list>
                                          ${ownedSpaces.map(
                                              (org) => html`<div
                                                  role="link"
                                                  class="menu-item horizontal layout"
                                                  @click=${() => this.go(`orgs/${org.id}/settings`)}
                                              >
                                                  <pl-icon icon="org"></pl-icon>
                                                  <div class="stretch ellipsis">${org.name}</div>
                                              </div>`
                                          )}
                                      </pl-list>
                                  </section>`
                                : ""}
                        </nav>
                    </pl-scroller>
                </div>

                <div class="stretch background relative">
                    <pl-settings-security class="fullbleed" ?hidden=${this._page !== "security"}></pl-settings-security>

                    <pl-settings-tools class="fullbleed" ?hidden=${this._page !== "tools"}></pl-settings-tools>

                    <pl-settings-account class="fullbleed" ?hidden=${this._page !== "account"}></pl-settings-account>

                    <pl-settings-display class="fullbleed" ?hidden=${this._page !== "display"}></pl-settings-display>

                    <pl-settings-tags class="fullbleed" ?hidden=${this._page !== "tags"}></pl-settings-tags>

                    <pl-settings-billing class="fullbleed" ?hidden=${this._page !== "billing"}></pl-settings-billing>

                    <pl-settings-extension
                        class="fullbleed"
                        ?hidden=${this._page !== "extension"}
                    ></pl-settings-extension>
                </div>
            </div>
        `;
    }
}
