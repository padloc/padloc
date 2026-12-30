import { translate as $l } from "@padloc/locale/src/translate";
import { app } from "../globals";
import { StateMixin } from "../mixins/state";
import { narrowWidth } from "../styles/config";
import { View } from "./view";
import "./icon";
import "./randomart";
import "./scroller";
import "./button";
import "./list";
import { customElement, state } from "lit/decorators.js";
import { css, html, type TemplateResult } from "lit";
import "./select";
import { Routing } from "../mixins/routing";
import "./settings-security";
import "./settings-tools";
import "./settings-account";
import "./settings-display";
import "./settings-billing";

import "./settings-tags";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";

@customElement("pl-settings")
export class Settings extends StateMixin(Routing(View)) {
    readonly routePattern = /^settings(?:\/(\w+))?/;

    protected get _pages() {
        return ["account", "security", "display", "tools", "billing", "tags"];
    }

    @state()
    protected _page?: string;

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
    }

    shouldUpdate() {
        return !!app.account;
    }

    static styles = [
        ...View.styles,
        css`
            nav {
                padding-inline: var(--spacing);
            }

            .menu-item {
                --focus-outline-color: var(--accent, var(--color-highlight));
            }

            .pane {
                --pane-left-width: 20em;
            }
        `,
    ];

    protected _renderMenuItem(page: string, icon: string, label: string) {
        return html`
            <div
                role="link"
                class="menu-item horizontal layout"
                aria-selected=${this._page === page}
                @click=${() => this.go(`settings/${page}`)}
            >
                <pl-icon icon=${icon}></pl-icon>
                <div class="stretch ellipsis">${label}</div>
            </div>
        `;
    }

    protected _renderMenuItems(...extra: TemplateResult[]) {
        const provisioning = app.getAccountProvisioning();
        return html`
            ${this._renderMenuItem("security", "lock", $l("Security"))}
            ${this._renderMenuItem("display", "display", $l("Display"))}
            ${this._renderMenuItem("tags", "tags", $l("Tags"))} ${this._renderMenuItem("tools", "tools", $l("Tools"))}
            ${extra} ${this._renderMenuItem("account", "user", $l("Account"))}
            <div
                role="link"
                class="menu-item horizontal layout"
                aria-selected=${this._page === "billing"}
                @click=${() => this.go("settings/billing")}
                ?hidden=${!provisioning.billingPage}
            >
                <pl-icon icon="billing"></pl-icon>
                <div class="stretch ellipsis">${$l("Billing")}</div>
                ${provisioning.status !== ProvisioningStatus.Active
                    ? html`<pl-icon icon="warning" class="negative highlighted"></pl-icon>`
                    : ""}
            </div>
        `;
    }

    protected _renderPages() {
        return html`
            <pl-settings-security class="fullbleed" ?hidden=${this._page !== "security"}></pl-settings-security>

            <pl-settings-tools class="fullbleed" ?hidden=${this._page !== "tools"}></pl-settings-tools>

            <pl-settings-account class="fullbleed" ?hidden=${this._page !== "account"}></pl-settings-account>

            <pl-settings-display class="fullbleed" ?hidden=${this._page !== "display"}></pl-settings-display>

            <pl-settings-tags class="fullbleed" ?hidden=${this._page !== "tags"}></pl-settings-tags>

            <pl-settings-billing class="fullbleed" ?hidden=${this._page !== "billing"}></pl-settings-billing>
        `;
    }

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
                            <pl-list>${this._renderMenuItems()}</pl-list>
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

                <div class="stretch background relative">${this._renderPages()}</div>
            </div>
        `;
    }
}
