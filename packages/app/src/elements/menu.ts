import { translate as $l } from "@padloc/locale/src/translate";
import { ErrorCode } from "@padloc/core/src/error";
import { Vault } from "@padloc/core/src/vault";
import { app } from "../globals";
import { shared } from "../styles";
import { alert } from "../lib/dialog";
import { checkSecurityReportDisabled } from "../lib/provisioning";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { inviteActions } from "./invite-actions";
import "./logo";
import "./button";
import "./drawer";
import "./scroller";
import "./list";
import "./popover";
import { customElement, property, state } from "lit/decorators.js";
import { css, html, LitElement, TemplateResult } from "lit";
import { formatDateFromNow, formatTheme } from "../lib/util";
import { until } from "lit/directives/until.js";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import "./icon";
import { fontWeightWithIcon } from "../styles/mixins";

// Keep the filter registered when its menu entry is hidden so All Vaults stays unselected.
export type MenuItems = Record<string, TemplateResult | undefined>;

@customElement("pl-menu")
export class Menu extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^([^\/]+)(?:\/([^\/]+)\/([^\/]+))?/;

    @property({ attribute: false })
    extraNavigationAction?: TemplateResult;

    // Each key is the item filter to set when navigating from this entry.
    @property({ attribute: false })
    extraMenuItems?: MenuItems;

    @property()
    selected: string;

    @state()
    private _expanded = new Set<string>();

    async handleRoute(
        [page, id, subPage]: [string, string, string],
        { vault, tag, favorites, recent, attachments, passkeys }: { [prop: string]: string }
    ) {
        this._expanded = new Set<string>();
        switch (page) {
            case "items":
                if (vault) {
                    this.selected = `vault/${vault}`;
                    const vlt = app.getVault(vault)!;
                    if (vlt?.org) {
                        this._expanded.add(`org_${vlt.org.id}_vaults`);
                    }
                } else if (tag) {
                    this.selected = `tag/${tag}`;
                    this._expanded.add(`tags`);
                } else if (favorites) {
                    this.selected = "favorites";
                } else if (recent) {
                    this.selected = "recent";
                } else if (attachments) {
                    this.selected = "attachments";
                } else if (passkeys) {
                    this.selected = "passkeys";
                } else {
                    this.selected = "items";
                }
                break;
            case "orgs":
                this._expanded.add(`org_${id}_vaults`);
                this.selected = `orgs/${id}`;
                break;
            case "invite":
                this.selected = `invite/${id}/${subPage}`;
                break;
            default:
                this.selected = page;
        }

        await this.updateComplete;
    }

    private _goTo(path: string, params?: any, e?: Event) {
        this.dispatchEvent(new CustomEvent("close-menu", { bubbles: true, composed: true }));
        this.go(path, params);
        e && e.stopPropagation();
    }

    private async _lock() {
        this.dispatchEvent(new CustomEvent("close-menu", { bubbles: true, composed: true }));
        await app.lock();
        this.go("unlock");
    }

    private _displayVaultError(vault: Vault, e?: Event) {
        e && e.stopPropagation();

        const error = vault.error!;

        switch (error.code) {
            case ErrorCode.UNSUPPORTED_VERSION:
                alert(
                    error.message ||
                        $l(
                            "A newer version of {0} is required to synchronize this vault. Please update to the latest version now!",
                            process.env.PL_APP_NAME!
                        ),
                    {
                        title: $l("Update Required"),
                        type: "warning",
                    }
                );
                return;
            case ErrorCode.MISSING_ACCESS:
                alert(
                    error.message ||
                        $l("This vault could not be synchronized because you no longer have access to it."),
                    {
                        title: $l("Sync Failed"),
                        type: "warning",
                    }
                );
                return;
            case ErrorCode.DECRYPTION_FAILED:
            case ErrorCode.ENCRYPTION_FAILED:
                alert(
                    error.message ||
                        $l(
                            "This vault could not be synchronized because you currently don't have access to it's data."
                        ),
                    {
                        title: $l("Sync Failed"),
                        type: "warning",
                    }
                );
                return;
            default:
                alert(
                    error.message ||
                        $l(
                            "An unknown error occured while synchronizing this vault. If this problem persists please contact customer support."
                        ),
                    {
                        title: $l("Sync Failed"),
                        type: "warning",
                    }
                );
                return;
        }
    }

    private _openMenu() {
        this.dispatchEvent(new CustomEvent("toggle-menu", { bubbles: true, composed: true }));
    }

    private _toggleExpanded(val: string) {
        // A collapsed tablet rail hides drawers, so reveal the requested group with the menu.
        if (this.renderRoot.querySelector(".rail-toggle")?.getClientRects().length) {
            this._expanded.add(val);
            this._openMenu();
        } else if (this._expanded.has(val)) {
            this._expanded.delete(val);
        } else {
            this._expanded.add(val);
        }
        this.requestUpdate();
    }

    private _nextTheme() {
        const currTheme = app.settings.theme;
        app.setSettings({ theme: currTheme === "auto" ? "dark" : currTheme === "dark" ? "light" : "auto" });
    }

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                flex-direction: column;
                position: relative;
                isolation: isolate;
                color: var(--color-foreground);
            }

            .rail-toggle {
                display: none;
            }

            @media (min-width: 801px) and (max-width: 1100px) {
                :host(:not([expanded], .hovering)) .rail-toggle {
                    display: flex;
                    position: absolute;
                    inset: var(--inset-top) auto auto 0;
                    width: var(--rail-width);
                    justify-content: center;
                    align-items: flex-start;
                    padding: 1.25em 0;
                    background: transparent;
                    color: inherit;
                    border: none;
                    font: inherit;
                    z-index: 1;
                }

                .menu-item {
                    --row-end: 0%;
                    --rail-transition: 0.3s cubic-bezier(0.6, 0, 0.2, 1);
                    clip-path: inset(0 var(--row-end) 0 0 round var(--border-radius));
                    transition: clip-path var(--rail-transition);
                }

                .menu-item[aria-selected="true"] {
                    box-shadow: none;
                }

                .menu-item[aria-selected="true"]::before {
                    width: auto;
                    right: var(--row-end);
                    box-shadow: var(--menu-item-selected-shadow);
                    transition: right var(--rail-transition);
                }

                .menu-item.expanded-only {
                    transition: opacity 0.2s ease, visibility 0s;
                }

                :host(:not([expanded], .hovering)) .expanded-only {
                    opacity: 0;
                    visibility: hidden;
                    pointer-events: none;
                    transition-delay: 0s, 0.2s;
                }

                .brand,
                .menu-item > .stretch {
                    transition: opacity 0.2s ease;
                }

                :host(:not([expanded], .hovering)) :is(.brand, .menu-item > .stretch) {
                    opacity: 0;
                    pointer-events: none;
                }

                :host(:not([expanded], .hovering)) .menu-footer > :not(.lock-button) {
                    visibility: hidden;
                }

                :host(:not([expanded], .hovering)) .menu-item {
                    --row-end: calc(100% - var(--rail-width) + 2 * var(--spacing));
                }

                :host(:not([expanded], .hovering)) pl-drawer {
                    max-height: 0;
                }
            }

            .sub-list {
                font-size: var(--font-size-small);
                display: block;
                padding-left: calc(2 * var(--spacing));
                padding-right: 0.3em;
            }

            .vault-note {
                padding: var(--spacing) calc(2 * var(--spacing));
                padding-inline-start: calc(5 * var(--spacing));
            }

            pl-logo {
                height: var(--menu-logo-height, 2.5em);
                width: var(--menu-logo-width, auto);
                margin: 1em auto 0 auto;
            }

            .menu-item {
                margin: 0 var(--spacing);
            }

            .menu-item[aria-expanded] {
                touch-action: manipulation;
            }

            /* Revealing controls on simulated hover can consume the first tap on iOS. */
            @media (hover: hover) and (pointer: fine) {
                .menu-item:not(:hover) > .menu-shortcut:not(:focus-within) {
                    opacity: 0;
                    pointer-events: none;
                }
            }

            .syncing {
                width: 20px;
                height: 20px;
                margin: 5px;
            }

            .errors-button {
                background: var(--color-negative);
                padding: 0;
                padding-right: 8px;
                display: flex;
                align-items: center;
                ${fontWeightWithIcon(700)}
            }

            .menu-footer {
                border-top: var(--menu-footer-border);
                padding-left: var(--spacing);
            }

            .menu-footer-button {
                --button-background: transparent;
                --button-color: var(--menu-footer-button-color, var(--button-color));
                --button-padding: var(--menu-footer-button-padding, 0.5em);
                --button-border-color: transparent;
                --button-height: calc(var(--rail-width) - 2 * var(--spacing));
                width: var(--button-height);
            }

            .menu-footer-action {
                margin-inline-start: auto;
            }

            .invite-button {
                margin-left: auto;
                width: auto;
            }

            .invite-options {
                max-width: min(60vw, 18em);
                max-height: 50vh;
                overflow: auto;
            }

            .menu-footer-button-icon {
                font-size: var(--menu-footer-button-icon-size);
                color: var(--menu-footer-button-color, var(--button-color));
            }

            .menu-footer-button-label {
                font-size: var(--menu-footer-button-label-size);
                color: var(--menu-footer-button-color, var(--button-color));
            }
        `,
    ];

    private _renderInvites() {
        const invites = inviteActions();
        if (!invites.length) return null;
        const [first] = invites;
        return html`
            <pl-button
                class="menu-footer-button invite-button"
                title=${$l("Invites")}
                .label=${`${$l("Invites")} (${invites.length})`}
                ?toggled=${invites.some(({ path }) => path === this.router.path)}
                @click=${() => {
                    if (invites.length === 1) this._goTo(first.path);
                }}
            >
                <pl-icon icon="mail"></pl-icon>
                <span class="small bold left-half-margined">${invites.length}</span>
            </pl-button>
            ${invites.length > 1
                ? html` <pl-popover hide-on-click .preferAlignment=${["top-left", "top"]}>
                      <div class="small invite-options">
                          ${invites.map(
                              ({ path, label }) => html`<pl-button
                                  class="transparent"
                                  ?toggled=${this.router.path === path}
                                  @click=${() => this._goTo(path)}
                              >
                                  <pl-icon icon="mail" class="right-margined"></pl-icon>
                                  ${label}
                              </pl-button>`
                          )}
                      </div>
                  </pl-popover>`
                : null}
        `;
    }

    render() {
        const mainVault = app.mainVault;
        const account = app.account;

        const tags = app.tags.filter((tag) => !tag.unlisted && !!tag.count);

        const count = app.count;

        const extraItems = Object.entries(this.extraMenuItems || {});
        const selectedFilter =
            this.selected === "items" && extraItems.find(([filter]) => this.router.params[filter] === "true")?.[0];

        return html`
            <button class="rail-toggle" aria-label="${$l("Menu")}" @click=${this._openMenu}>
                <pl-icon icon="menu"></pl-icon>
            </button>
            <div class="padded brand">
                <pl-logo></pl-logo>

                <div class="subtle tiny text-centering">v${process.env.PL_VENDOR_VERSION}</div>

                <div class="spacer"></div>
            </div>

            <pl-scroller class="stretch">
                <pl-list itemSelector=".menu-item">
                    ${extraItems.map(
                        ([filter, content]) =>
                            content &&
                            html`
                                <div
                                    class="menu-item"
                                    role="link"
                                    @click=${() => this._goTo("items", { [filter]: "true" })}
                                    aria-selected=${selectedFilter === filter}
                                >
                                    ${content}
                                </div>
                            `
                    )}

                    <div
                        class="menu-item"
                        role="link"
                        @click=${() => this._goTo("items", {})}
                        aria-selected=${this.selected === "items" && !selectedFilter}
                    >
                        <pl-icon icon="vaults"></pl-icon>
                        <div class="stretch">${$l("All Vaults")}</div>
                        <div class="small subtle">${count.total}</div>
                    </div>

                    <div
                        class="menu-item"
                        role="link"
                        class="transparent horizontal center-aligning text-left-aligning spacing layout"
                        @click=${() => this._goTo("items", { recent: true })}
                        aria-selected=${this.selected === "recent"}
                    >
                        <pl-icon icon="time"></pl-icon>

                        <div class="stretch">${$l("Recently Used")}</div>

                        <div class="small subtle">${count.recent}</div>
                    </div>

                    <div
                        class="menu-item favorites"
                        role="link"
                        @click=${() => this._goTo("items", { favorites: true })}
                        aria-selected=${this.selected === "favorites"}
                    >
                        <pl-icon icon="favorite"></pl-icon>

                        <div class="stretch">${$l("Favorites")}</div>

                        <div class="small subtle">${count.favorites}</div>
                    </div>

                    ${mainVault
                        ? html`
                              <div
                                  class="menu-item"
                                  @click=${() => this._goTo("items", { vault: mainVault.id })}
                                  aria-selected=${this.selected === `vault/${mainVault.id}`}
                              >
                                  <pl-icon icon="vault"></pl-icon>
                                  <div class="stretch">${$l("My Vault")}</div>
                                  ${mainVault.error
                                      ? html`
                                            <pl-button
                                                class="small negative borderless skinny negatively-margined"
                                                @click=${(e: Event) => this._displayVaultError(mainVault, e)}
                                            >
                                                <pl-icon icon="error"></pl-icon>
                                            </pl-button>
                                        `
                                      : html` <div class="small subtle">${mainVault.items.size}</div> `}
                              </div>
                          `
                        : ""}
                    ${app.orgs.map((org) => {
                        const vaults = app.vaults.filter((v) => v.org && v.org.id === org.id);
                        const isAdmin = org.isAdmin(account!);
                        const expanded = this._expanded.has(`org_${org.id}_vaults`);

                        return html`
                            <div>
                                <div
                                    class="menu-item"
                                    @click=${() => this._toggleExpanded(`org_${org.id}_vaults`)}
                                    aria-expanded=${expanded}
                                >
                                    <pl-icon icon="org"></pl-icon>
                                    <div class="stretch ellipsis">${org.name}</div>
                                    <pl-button
                                        class="small transparent round slim negatively-margined menu-shortcut"
                                        @click=${(e: Event) => this._goTo(`orgs/${org.id}/members`, undefined, e)}
                                        ?hidden=${!isAdmin}
                                    >
                                        <pl-icon icon="settings"></pl-icon>
                                    </pl-button>
                                    <pl-icon icon="chevron-down" class="small subtle dropdown-icon"></pl-icon>
                                </div>

                                <pl-drawer .collapsed=${!expanded}>
                                    ${!vaults.length
                                        ? html`<div class="vault-note small subtle" aria-hidden=${!expanded}>
                                              ${$l("No vaults shared with you yet.")}
                                          </div>`
                                        : null}
                                    <pl-list class="sub-list">
                                        ${vaults.map((vault) => {
                                            return html`
                                                <div
                                                    class="menu-item"
                                                    @click=${() => this._goTo("items", { vault: vault.id })}
                                                    aria-selected=${this.selected === `vault/${vault.id}`}
                                                >
                                                    <pl-icon icon="vault"></pl-icon>
                                                    <div class="stretch ellipsis">${vault.name}</div>

                                                    ${vault.error
                                                        ? html`
                                                              <pl-button
                                                                  class="small negative borderless skinny negatively-margined"
                                                                  @click=${(e: Event) =>
                                                                      this._displayVaultError(vault, e)}
                                                              >
                                                                  <pl-icon icon="error"></pl-icon>
                                                              </pl-button>
                                                          `
                                                        : html` <div class="small subtle">${vault.items.size}</div> `}
                                                </div>
                                            `;
                                        })}

                                        <div
                                            class="menu-item"
                                            aria-selected=${this.selected === `orgs/${org.id}`}
                                            @click=${() => this._goTo(`orgs/${org.id}/members`)}
                                            ?hidden=${!isAdmin}
                                        >
                                            <pl-icon icon="settings"></pl-icon>
                                            <div class="stretch">${$l("Manage")}</div>
                                            ${app.getOrgProvisioning(org).status !== ProvisioningStatus.Active
                                                ? html`<pl-icon
                                                      icon="warning"
                                                      class="small negative highlighted"
                                                  ></pl-icon>`
                                                : ""}
                                        </div>
                                    </pl-list>
                                </pl-drawer>
                            </div>
                        `;
                    })}
                    <div
                        class="menu-item subtle ${app.orgs.length ? "expanded-only" : ""}"
                        ?hidden=${app.getAccountFeatures().createOrg.hidden}
                        @click=${() =>
                            this.dispatchEvent(new CustomEvent("create-org", { bubbles: true, composed: true }))}
                    >
                        <pl-icon icon=${app.orgs.length ? "add" : "org"}></pl-icon>

                        <div class="stretch">${app.orgs.length ? $l("New Space") : $l("Create Shared Space")}</div>
                    </div>

                    <div>
                        <div
                            class="menu-item"
                            @click=${() => this._toggleExpanded("tags")}
                            aria-expanded=${this._expanded.has("tags")}
                        >
                            <pl-icon icon="tags"></pl-icon>
                            <div class="stretch ellipsis">${$l("Tags")}</div>
                            <pl-button
                                class="small transparent round slim negatively-margined menu-shortcut"
                                @click=${(e: Event) => this._goTo(`settings/tags`, undefined, e)}
                            >
                                <pl-icon icon="settings"></pl-icon>
                            </pl-button>
                            <pl-icon icon="chevron-down" class="small subtle dropdown-icon"></pl-icon>
                        </div>

                        <pl-drawer .collapsed=${!this._expanded.has("tags")}>
                            <pl-list class="sub-list">
                                ${tags.map(
                                    ({ name, count, color }) => html`
                                        <div
                                            class="menu-item"
                                            @click=${() => this._goTo("items", { tag: name })}
                                            aria-selected=${this.selected === `tag/${name}`}
                                            style="color: ${color || "inherit"}"
                                        >
                                            <pl-icon icon="tag"></pl-icon>

                                            <div class="stretch ellipsis">${name}</div>

                                            <div class="small subtle">${count}</div>
                                        </div>
                                    `
                                )}

                                <div class="menu-item subtle" @click=${() => this._goTo(`settings/tags`)}>
                                    <pl-icon icon="settings"></pl-icon>

                                    <div class="stretch">${$l("Manage Tags")}</div>
                                </div>
                            </pl-list>
                        </pl-drawer>
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => this._goTo("items", { attachments: true })}
                        aria-selected=${this.selected === "attachments"}
                    >
                        <pl-icon icon="attachment"></pl-icon>

                        <div class="stretch">${$l("Attachments")}</div>

                        <div class="small subtle">${count.attachments}</div>
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => this._goTo("items", { passkeys: true })}
                        aria-selected=${this.selected === "passkeys"}
                    >
                        <pl-icon icon="passkey"></pl-icon>

                        <div class="stretch">${$l("Passkeys")}</div>

                        <div class="small subtle">${count.passkeys}</div>
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => !checkSecurityReportDisabled() && this._goTo("report")}
                        aria-selected=${this.selected === "report"}
                        ?hidden=${app.getAccountFeatures().securityReport.hidden}
                    >
                        <pl-icon icon="audit-pass"></pl-icon>

                        <div class="stretch">${$l("Security Report")}</div>

                        ${count.report ? html` <div class="small negative highlighted">${count.report}</div> ` : ""}
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => this._goTo("generator")}
                        aria-selected=${this.selected === "generator"}
                    >
                        <pl-icon icon="generate"></pl-icon>

                        <div class="stretch">${$l("Password Generator")}</div>
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => this._goTo("settings")}
                        aria-selected=${this.selected === "settings"}
                    >
                        <pl-icon icon="settings"></pl-icon>

                        <div class="stretch">${$l("Settings")}</div>

                        ${app.getAccountProvisioning().status !== ProvisioningStatus.Active
                            ? html` <pl-icon icon="warning" class="small negative highlighted"></pl-icon> `
                            : ""}
                    </div>

                    <div
                        class="menu-item"
                        @click=${() => this._goTo("support")}
                        aria-selected=${this.selected === "support"}
                    >
                        <pl-icon icon="support"></pl-icon>

                        <div class="stretch">${$l("Support")}</div>
                    </div>

                    <div class="spacer"></div>
                </pl-list>
            </pl-scroller>

            <div class="half-padded center-aligning horizontal layout menu-footer">
                <pl-button class="menu-footer-button round lock-button" @click=${this._lock} title="${$l("Lock App")}">
                    <div class="vertical centering layout">
                        <pl-icon icon="lock" class="menu-footer-button-icon"></pl-icon>
                        <div class="menu-footer-button-label">${$l("Lock")}</div>
                    </div>
                </pl-button>
                <pl-button
                    class="menu-footer-button round"
                    @click=${this._nextTheme}
                    title="${$l("Theme:")} ${formatTheme(app.settings.theme)}"
                >
                    <div class="vertical centering layout">
                        <pl-icon icon="theme-${app.settings.theme}" class="menu-footer-button-icon"></pl-icon>
                        <div class="menu-footer-button-label">${$l("Theme")}</div>
                    </div>
                </pl-button>
                <pl-popover
                    class="double-padded tiny"
                    trigger="hover"
                    .preferAlignment=${["top", "top-left", "top-right"]}
                >
                    <strong>${$l("Theme:")}</strong> ${formatTheme(app.settings.theme)}
                </pl-popover>
                <pl-button
                    class="menu-footer-button round"
                    @click=${() => app.synchronize()}
                    .state=${app.state.syncing ? "loading" : "idle"}
                >
                    <div class="vertical centering layout">
                        <pl-icon icon="refresh" class="menu-footer-button-icon"></pl-icon>
                        <div class="menu-footer-button-label">${$l("Sync")}</div>
                    </div>
                </pl-button>
                <pl-popover
                    class="double-padded tiny"
                    trigger="hover"
                    .preferAlignment=${["top", "top-left", "top-right"]}
                >
                    <strong>${$l("Last Sync:")}</strong> ${app.state.stats.lastSync
                        ? until(formatDateFromNow(app.state.stats.lastSync), "")
                        : $l("Never")}
                </pl-popover>
                ${this._renderInvites()} ${this.extraNavigationAction}
            </div>
        `;
    }
}
