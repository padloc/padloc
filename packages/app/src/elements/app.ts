import "./watercolor";
import { css, html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { translate as $l } from "@padloc/locale/src/translate";
import { VaultItem } from "@padloc/core/src/item";
import { shared, mixins } from "../styles";
import { app, router } from "../globals";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { AutoLock } from "../mixins/auto-lock";
import { ErrorHandling } from "../mixins/error-handling";
import { AutoSync } from "../mixins/auto-sync";
import { ServiceWorker } from "../mixins/service-worker";
import { alert, confirm, prompt, dialog } from "../lib/dialog";
import { Dialog } from "./dialog";
import { CreateOrgDialog } from "./create-org-dialog";
import { CreateItemDialog } from "./create-item-dialog";
import { startFieldDrag } from "../lib/field-drag";
import { StartupUnlock } from "../lib/startup-unlock";
import "./icon";
import "./start";
import "./org-view";
import "./settings";
import "./import-dialog";
import "./generator-view";
import { inviteActions, inviteCountStyles } from "./invite-actions";
import "./invite-recipient-dialog";
import type { InviteRecipientDialog } from "./invite-recipient-dialog";
import "./report";
import "./support";
import "./menu";
import type { MenuItems } from "./menu";
import "./popover";
import { registerPlatformAuthenticator, supportsPlatformAuthenticator } from "@padloc/core/src/platform";
import { AuthPurpose } from "@padloc/core/src/auth";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import "./rich-content";
import {
    alertDisabledFeature,
    checkSecurityReportDisabled,
    displayProvisioning,
    getDefaultStatusLabel,
} from "../lib/provisioning";
import type { ItemSuggestions } from "../lib/item-autofill";
import { ItemsView } from "./items";
import { wait, throttle } from "@padloc/core/src/util";
import { auditVaults } from "../lib/audit";
import { stringToBase64 } from "@padloc/core/src/encoding";

@customElement("pl-app")
export class App extends ServiceWorker(StateMixin(AutoSync(ErrorHandling(AutoLock(Routing(LitElement)))))) {
    @property({ attribute: false })
    readonly routePattern = /^([^\/]*)(?:\/([^\/]+))?/;

    @property({ type: Boolean, reflect: true, attribute: "singleton-container" })
    readonly singletonContainer = true;

    @dialog("pl-create-org-dialog")
    private _createOrgDialog: CreateOrgDialog;

    @dialog("pl-create-item-dialog")
    private _createItemDialog: CreateItemDialog;

    @dialog("pl-invite-recipient-dialog")
    private _inviteDialog: InviteRecipientDialog;

    // Track the invite route separately so _page keeps the underlying view visible.
    private _invitePath?: string;

    private _pages = [
        "start",
        "unlock",
        "login",
        "signup",
        "recover",
        "items",
        "settings",
        "orgs",
        "invite",
        "generator",
        "report",
        "support",
    ];

    @state()
    protected _page: string = "start";

    @state()
    private _menuOpen: boolean = false;

    @query(".wrapper")
    protected _wrapper: HTMLDivElement;

    @query("pl-items")
    protected _items: ItemsView;

    protected get _itemSuggestions(): ItemSuggestions | undefined {
        return undefined;
    }

    protected readonly _startupUnlock = new StartupUnlock(
        this.load().then(
            () => app.state.loggedIn && app.state.locked && app.remembersMasterKey && router.path !== "recover"
        )
    );

    async load() {
        await app.load();
        // Try syncing account so user can unlock with new password in case it has changed
        if (app.state.loggedIn) {
            app.fetchAccount();
            app.fetchAuthInfo();
        }
        // this.routeChanged();
        const spinner = document.querySelector(".spinner") as HTMLElement;
        spinner.style.display = "none";
        this.classList.add("loaded");
    }

    async handleRoute(
        [page]: [string, string],
        { next, ...params }: { [prop: string]: string | undefined },
        path: string
    ) {
        if (this._invitePath && this._invitePath !== path) {
            // Clear the path before dismissing so _showInvite knows navigation already happened.
            this._invitePath = undefined;
            this._inviteDialog.dismiss();
        }

        if (page === "oauth") {
            const url = new URL(window.location.toString());
            const params = url.searchParams;
            const error = params.get("error");
            if (error) {
                alert(error, { title: $l("Something Went Wrong"), type: "warning" });
                this.go("", { error: undefined, code: undefined, state: undefined }, true);
                return;
            }
            const code = params.get("code");
            const state = params.get("state") || undefined;
            const pendingAuthData = stringToBase64(JSON.stringify({ code, state }));
            this.go("start", { pendingAuth: state, pendingAuthData }, true);
            return;
        }

        if (!app.state.loggedIn) {
            if (!["start", "login", "signup", "recover"].includes(page)) {
                this.go("start", { next: path || undefined, ...params }, true);
                return;
            }
        } else if (app.state.locked) {
            if (!["unlock", "recover"].includes(page)) {
                this.go("unlock", { next: next || path || undefined, ...params }, true);
                return;
            }
        } else if (next && !["start", "login", "unlock", "signup", "recover"].includes(next)) {
            this.go(next, params, true);
            return;
        }

        if (!page || !this._pages.includes(page)) {
            this.redirect("items");
            return;
        }

        // Direct links and history navigation bypass the menu and phone navigation.
        if (page === "report" && checkSecurityReportDisabled()) {
            this.go("items", {}, true);
            return;
        }

        if (page === "invite") {
            if (this._invitePath === path) return;
            const [, orgId, inviteId] = path.split("/");
            if (!orgId || !inviteId) return this.redirect("items");

            // For a direct link, replace the current history entry with All Vaults,
            // then push the invite so Back closes it and Forward reopens it.
            if (["start", "login", "signup", "recover", "unlock"].includes(this._page)) {
                this._page = "items";
                this.go("items", {}, true);
                this.go(path, {});
            }
            this._menuOpen = false;
            this._invitePath = path;
            this._showInvite(path, orgId, inviteId);
        } else {
            this._page = page;
        }
        const unlocked = !["start", "login", "signup", "recover", "unlock"].includes(page);
        setTimeout(() => this._wrapper.classList.toggle("active", unlocked), unlocked ? 600 : 0);
    }

    private async _showInvite(path: string, orgId: string, inviteId: string) {
        const result = await this._inviteDialog.show(app.getInvite(orgId, inviteId));
        // Only a dialog that still owns the current route should navigate on close.
        if (router.path !== path || this._invitePath !== path || app.state.locked) return;

        if (result === "owner") {
            this.redirect(`orgs/${orgId}/invites/${inviteId}`);
        } else if (router.canGoBack) {
            router.back();
        } else {
            this.go("items", {}, true);
        }
    }

    static styles = [
        shared,
        inviteCountStyles,
        css`
            @keyframes fadeIn {
                from {
                    opacity: 0;
                }
            }

            .start-action {
                position: absolute;
                top: var(--spacing);
                right: var(--spacing);
                z-index: 6;
            }

            .start-action button {
                display: grid;
                place-items: center;
                border: 0;
                background: transparent;
                border-radius: var(--button-border-radius);
                color: var(--color-foreground);
                cursor: pointer;
                font: inherit;
                width: 2.75em;
                height: 2.75em;
            }

            .start-action button:hover {
                background: var(--color-shade-1);
            }

            :host(:not(.loaded)) {
                display: none;
            }

            :host {
                font-family: var(--font-family), var(--font-family-fallback) !important;
                font-size: var(--font-size-base);
                ${mixins.fontWeightWithIcon(css`var(--font-weight-default)`)}
                overflow: hidden;
                color: var(--color-foreground);
                position: fixed;
                width: 100%;
                height: 100%;
                animation: fadeIn 0.5s;
                display: flex;
                flex-direction: column;
                isolation: isolate;
                letter-spacing: var(--letter-spacing);
                --inset-top: max(calc(env(safe-area-inset-top, 0) - 0.5em), 0em);
                --inset-bottom: max(calc(env(safe-area-inset-bottom, 0) - 1em), 0em);
            }

            .main {
                perspective: 1000px;
                flex: 1;
                position: relative;
            }

            .wrapper {
                --rail-width: 3.75em;
                display: flex;
                isolation: isolate;
                transform-origin: 0 center;
                transition: transform 0.4s cubic-bezier(0.6, 0, 0.2, 1), filter 0.4s;
                ${mixins.fullbleed()};
            }

            pl-menu {
                width: var(--menu-width);
                padding-top: var(--inset-top);
                padding-bottom: var(--inset-bottom);
            }

            .views {
                --scroller-bottom-shadow-opacity: 0;
                background: var(--color-background);
                flex: 1;
                position: relative;
                overflow: hidden;
            }

            .views > * {
                ${mixins.fullbleed()};
                top: var(--inset-top);
            }

            .wrapper:not(.active),
            :host(.dialog-open) .wrapper {
                transform: translate3d(0, 0, -150px) rotateX(5deg);
                border-radius: var(--border-radius-large);
                overflow: hidden;
            }

            :host(.dialog-open.hide-app) {
                background: transparent;
            }

            :host(.dialog-open.hide-app) .main > * {
                opacity: 0;
            }

            .offline-indicator {
                background: var(--color-negative);
                color: var(--color-background);
                --button-transparent-color: var(--color-background);
                padding: var(--spacing);
                text-align: center;
                z-index: 100;
                ${mixins.fontWeightWithIcon(600)}
                font-size: var(--font-size-small);
                position: relative;
                padding-top: max(var(--inset-top), 0.5em);
                margin-bottom: calc(-1 * var(--inset-top));
            }

            .offline-indicator pl-button {
                position: absolute;
                right: 0.2em;
                bottom: 0.15em;
            }

            .menu-scrim {
                ${mixins.fullbleed()};
                z-index: 10;
                background: var(--color-white);
                opacity: 0.3;
                transition: opacity 0.3s;
                display: none;
            }

            .phone-nav {
                display: none;
            }

            .wrapper::before {
                ${mixins.glassLayer()}
                background: var(--menu-background);
            }

            @media (min-width: 801px) {
                .views {
                    background: transparent;
                    overflow: visible;
                }

                .views > :not(.menu-scrim) {
                    --panel-shadow: 0 0.125em 0.5em rgb(0 0 0 / 7%);
                    inset: var(--spacing) var(--spacing) var(--spacing) var(--panel-left-inset, 0);
                    top: calc(var(--inset-top) + var(--spacing));
                }

                .views > :not(.menu-scrim, pl-items, .settings-view, pl-org-view, pl-report) {
                    background: var(--color-background);
                    border-radius: var(--border-radius-large);
                    box-shadow: var(--panel-shadow);
                }

                .views > :is(pl-items, .settings-view, pl-org-view, pl-report) {
                    background: transparent;
                    overflow: visible;
                }
            }

            @media (max-width: 1100px) {
                .views {
                    transition: transform 0.3s cubic-bezier(0.6, 0, 0.2, 1);
                    ${mixins.fullbleed()};
                }

                .views {
                    margin: 0;
                    --panel-left-inset: var(--spacing);
                }

                :host(.menu-open) .views {
                    transform: translate(var(--menu-width), 0);
                }

                pl-menu {
                    transition: transform 0.3s cubic-bezier(0.6, 0, 0.2, 1), opacity 0.3s cubic-bezier(0.6, 0, 0.2, 1);
                }

                .menu-scrim {
                    display: block;
                }

                :host(:not(.menu-open)) .menu-scrim {
                    opacity: 0;
                    pointer-events: none;
                }

                :host(:not(.menu-open)) pl-menu {
                    opacity: 0;
                    transform: translate(-100px, 0);
                }
            }

            @media (max-width: 800px) {
                :host {
                    --nav-height: 3.5em;
                    --nav-inset: max(0px, calc(env(safe-area-inset-bottom, 0px) - 0.75em));
                    --phone-bottom: calc(var(--nav-height) + var(--nav-inset));
                    --phone-left: env(safe-area-inset-left, 0px);
                    --phone-right: env(safe-area-inset-right, 0px);
                }

                .views {
                    --inset-top: 0em;
                    --inset-bottom: 0em;
                    inset: max(env(safe-area-inset-top, 0px), var(--spacing)) calc(var(--phone-right) + var(--spacing))
                        var(--phone-bottom) calc(var(--phone-left) + var(--spacing));
                    border-radius: var(--border-radius-large);
                    box-shadow: 0 0.125em 0.5em rgb(0 0 0 / 7%);
                }

                pl-menu {
                    margin-left: var(--phone-left);
                    padding-top: env(safe-area-inset-top, 0px);
                    padding-bottom: var(--nav-inset);
                }

                :host(.menu-open) .phone-nav {
                    transform: translateX(var(--menu-width));
                }

                .phone-nav {
                    transition: transform 0.3s cubic-bezier(0.6, 0, 0.2, 1);
                    position: absolute;
                    inset: auto var(--phone-right) var(--nav-inset) var(--phone-left);
                    height: var(--nav-height);
                    display: grid;
                    grid-auto-flow: column;
                    grid-auto-columns: minmax(0, 1fr);
                    align-items: center;
                    padding: 0 var(--spacing);
                }

                .phone-nav button {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    height: 2.75em;
                    border: none;
                    border-radius: var(--button-border-radius);
                    background: transparent;
                    color: var(--color-foreground);
                    font: inherit;
                    padding: 0;
                    cursor: pointer;
                }

                .phone-nav button > pl-icon {
                    font-size: calc((1em + var(--font-size-large)) / 2);
                }

                .phone-nav button:disabled {
                    opacity: 0.5;
                    cursor: default;
                }

                @media (hover: hover) {
                    .phone-nav button:enabled:hover {
                        background: var(--color-shade-1);
                    }

                    .phone-nav button[aria-current="page"]:enabled:hover {
                        background: color-mix(in srgb, var(--accent) 10%, var(--peach));
                    }
                }

                .phone-nav button[aria-current="page"],
                .phone-nav button:enabled:active {
                    color: var(--accent);
                    background: var(--peach);
                }

                .phone-nav button[aria-current="page"] {
                    box-shadow: var(--menu-item-selected-shadow);
                }

                .org-options {
                    display: block;
                    max-height: 50vh;
                    max-width: min(80vw, 22em);
                    overflow: auto;
                }
            }

            @media (min-width: 801px) and (max-width: 1100px) {
                .views {
                    left: var(--rail-width);
                    overflow: visible;
                    --panel-left-inset: 0;
                }

                :host(.menu-open) .views,
                pl-menu.hovering + .views {
                    transform: translateX(calc(var(--menu-width) - var(--rail-width)));
                }

                :host(:not(.menu-open)) pl-menu {
                    opacity: 1;
                    transform: none;
                }
            }

            @media (min-width: 1441px) {
                .wrapper {
                    border-radius: var(--border-radius-large);
                    overflow: hidden;
                    box-shadow: var(--app-wrapper-shadow);
                    margin: auto;
                    overflow: hidden;
                    top: 2em;
                    left: 2em;
                    right: 2em;
                    bottom: 2em;
                    max-width: 1440px;
                    max-height: 900px;
                }

                .wrapper:not(.active) {
                    filter: blur(2px);
                }
            }
        `,
    ];

    protected _extraNavigationAction(_wide = false): TemplateResult | typeof nothing {
        return nothing;
    }

    protected _renderMenuItems(_suggestions?: ItemSuggestions): MenuItems | undefined {
        return undefined;
    }

    protected _renderSettings() {
        return html`<pl-settings class="settings-view" ?hidden=${this._page !== "settings"}></pl-settings>`;
    }

    protected _openVaults() {
        this._closeMenu();
        this.go("items", {});
    }

    private _phoneNav() {
        const account = app.account;
        if (!account || app.state.locked) return html``;
        const managedOrgs = app.orgs.filter((org) => org.isAdmin(account));
        const invites = inviteActions();
        const { status, features } = app.getAccountProvisioning();
        const { createOrg } = features;
        const showCreate =
            !managedOrgs.length && status === ProvisioningStatus.Active && !createOrg.hidden && !createOrg.disabled;
        const showPicker = managedOrgs.length > 1 || invites.length > 0 || showCreate;
        const reportCount = app.count.report;
        const current = (...pages: string[]) => (pages.includes(this._page) ? "page" : "false");
        const navigate = (path: string) => {
            this._menuOpen = false;
            this.go(path, {});
        };
        return html`
            <nav class="phone-nav">
                <button aria-label=${$l("Menu")} aria-expanded=${this._menuOpen} @click=${this._toggleMenu}>
                    <pl-icon icon="menu"></pl-icon>
                </button>
                <button aria-label=${$l("Vaults & Items")} aria-current=${current("items")} @click=${this._openVaults}>
                    <pl-icon icon="vaults"></pl-icon>
                </button>
                <button
                    aria-label=${invites.length
                        ? `${$l("Spaces")}, ${$l("Invites")} (${invites.length})`
                        : $l("Spaces")}
                    ?disabled=${!managedOrgs.length && !showPicker}
                    aria-current=${current("orgs")}
                    aria-haspopup=${showPicker ? "menu" : "false"}
                    @click=${() => {
                        this._menuOpen = false;
                        if (!showPicker && managedOrgs.length === 1) navigate(`orgs/${managedOrgs[0].id}/members`);
                    }}
                >
                    <pl-icon icon="org"></pl-icon>
                    ${invites.length
                        ? html`<span class="invite-count tiny bold left-half-margined">${invites.length}</span>`
                        : null}
                </button>
                ${showPicker
                    ? html`<pl-popover hide-on-click .preferAlignment=${["top", "top-left"]}>
                          <pl-list class="small org-options">
                              ${managedOrgs.map(
                                  (org) => html` <div
                                      class="popover-padded list-item center-aligning spacing horizontal layout hover click"
                                      @click=${() => navigate(`orgs/${org.id}/members`)}
                                  >
                                      <pl-icon icon="org"></pl-icon><span class="ellipsis">${org.name}</span>
                                  </div>`
                              )}
                              ${invites.map(
                                  ({ path, label }) => html` <div
                                      class="popover-padded list-item center-aligning spacing horizontal layout hover click"
                                      @click=${() => navigate(path)}
                                  >
                                      <pl-icon icon="mail"></pl-icon>${label}
                                  </div>`
                              )}
                              ${showCreate
                                  ? html`
                                        <div
                                            class="popover-padded list-item center-aligning spacing horizontal layout hover click"
                                            @click=${this._createOrg}
                                        >
                                            <pl-icon icon="org"></pl-icon><span>${$l("Create Shared Space")}</span>
                                        </div>
                                    `
                                  : null}
                          </pl-list>
                      </pl-popover>`
                    : null}
                <button
                    aria-label=${reportCount ? `${$l("Security Report")} (${reportCount})` : $l("Security Report")}
                    aria-current=${current("report")}
                    ?hidden=${app.getAccountFeatures().securityReport.hidden}
                    @click=${() => !checkSecurityReportDisabled() && navigate("report")}
                >
                    <pl-icon icon="audit-pass"></pl-icon>
                    ${reportCount
                        ? html`<span class="small bold negative highlight left-half-margined">${reportCount}</span>`
                        : null}
                </button>
                <button
                    aria-label=${$l("Settings")}
                    aria-current=${current("settings")}
                    @click=${() => navigate("settings")}
                >
                    <pl-icon icon="settings"></pl-icon>
                </button>
                ${this._extraNavigationAction()}
            </nav>
        `;
    }

    render() {
        const provisioning = app.getAccountProvisioning();
        const suggestions = this._itemSuggestions;
        return html`
            ${app.offline
                ? html`
                      <div class="offline-indicator">
                          ${$l("o f f l i n e")}

                          <pl-button class="transparent skinny" @click=${this._showOfflineAlert}>
                              <pl-icon icon="info-round"></pl-icon>
                          </pl-button>
                      </div>
                  `
                : provisioning?.status === ProvisioningStatus.Frozen
                ? html`
                      <div class="offline-indicator">
                          ${provisioning.statusLabel || getDefaultStatusLabel(provisioning.status)}

                          <pl-button class="transparent skinny" @click=${() => displayProvisioning(provisioning)}>
                              <pl-icon icon="info-round"></pl-icon>
                          </pl-button>
                      </div>
                  `
                : ""}

            <pl-watercolor aria-hidden="true"></pl-watercolor>
            <div class="main">
                <pl-start id="startView" .startupUnlock=${this._startupUnlock} active></pl-start>
                ${!app.account || app.state.locked
                    ? html`<div class="start-action">${this._extraNavigationAction()}</div>`
                    : null}

                <div class="wrapper">
                    <pl-menu
                        .extraNavigationAction=${this._extraNavigationAction(true)}
                        .extraMenuItems=${this._renderMenuItems(suggestions)}
                        ?expanded=${this._menuOpen}
                        @pointerenter=${(e: PointerEvent) => {
                            if (e.pointerType === "mouse") (e.currentTarget as HTMLElement).classList.add("hovering");
                        }}
                        @pointerleave=${(e: PointerEvent) =>
                            (e.currentTarget as HTMLElement).classList.remove("hovering")}
                        @close-menu=${(e: Event) => {
                            this._menuOpen = false;
                            (e.currentTarget as HTMLElement).classList.remove("hovering");
                        }}
                    ></pl-menu>

                    <div class="views">
                        ${this._renderSettings()}

                        <pl-org-view ?hidden=${this._page !== "orgs"}></pl-org-view>

                        <pl-items .suggestions=${suggestions} ?hidden=${this._page !== "items"}></pl-items>

                        <pl-generator-view ?hidden=${this._page !== "generator"}></pl-generator-view>

                        <pl-report ?hidden=${this._page !== "report"}></pl-report>

                        <pl-support ?hidden=${this._page !== "support"}></pl-support>

                        <div
                            class="menu-scrim"
                            @touchstart=${(e: MouseEvent) => this._closeMenu(e)}
                            @click=${(e: MouseEvent) => this._closeMenu(e)}
                        ></div>
                    </div>
                    ${this._phoneNav()}
                </div>

                <slot></slot>
            </div>
        `;
    }

    async stateChanged() {
        if (!app.state.locked) this._startupUnlock.cancel();
        super.stateChanged();

        const provisioning = app.getAccountProvisioning();

        if (
            provisioning &&
            [ProvisioningStatus.Unprovisioned, ProvisioningStatus.Suspended].includes(provisioning.status)
        ) {
            await app.logout();
            this.go("start");
            displayProvisioning(provisioning);
        } else if (!this.state.locked) {
            this._scheduleRunAudits();
        }
    }

    updated(changes: Map<string, any>) {
        if (changes.has("_menuOpen")) {
            this.classList.toggle("menu-open", this._menuOpen);
        }

        const theme = this.theme;
        document.body.classList.toggle("theme-dark", theme === "dark");
        document.body.classList.toggle("theme-light", theme === "light");
    }

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener("toggle-menu", () => this._toggleMenu());
        this.addEventListener("dialog-open", (e: any) => this._dialogOpen(e));
        this.addEventListener("dialog-close", () => this._dialogClose());
        this.addEventListener("create-item", () => this._newItem());
        this.addEventListener("create-org", () => this._createOrg());
        this.addEventListener("field-dragged", (e: any) => this._fieldDragged(e));
        window.addEventListener("backbutton", () => this._androidBack());
        this.addEventListener("enable-biometric-auth", (e: any) => this._enableBiometricAuth(e));
        document.addEventListener("keydown", (e: KeyboardEvent) => this._keydown(e));
    }

    _toggleMenu() {
        this._menuOpen = !this._menuOpen;
    }

    _closeMenu(e?: MouseEvent) {
        this._menuOpen = false;
        e?.preventDefault();
    }

    _dialogOpen(e: CustomEvent) {
        const dialog = e.target as Dialog<any, any>;
        this.classList.add("dialog-open");
        if (dialog.hideApp) {
            this.classList.add("hide-app");
        }
    }

    _dialogClose() {
        const remaining = [...Dialog.openDialogs].filter((dialog) => dialog.open && dialog.isConnected);
        this.classList.toggle("dialog-open", remaining.length > 0);
        this.classList.toggle(
            "hide-app",
            remaining.some((dialog) => dialog.hideApp)
        );
    }

    async _keydown(event: KeyboardEvent) {
        if (this.state.locked) {
            return;
        }

        const control = event.ctrlKey || event.metaKey;

        // ESCAPE -> Back
        if (event.key === "Escape") {
            if (Dialog.openDialogs.size) {
                Dialog.closeAll();
            }
        }
        // CTRL/CMD (+ Shift) + F -> Search (All)
        else if (control && event.key === "f") {
            event.preventDefault();
            this.go("items");
            await wait(100);
            this._items.search();
        }
    }

    _androidBack() {
        if (this._invitePath) return;
        if (!this.app.state.locked && router.canGoBack) {
            router.back();
        } else {
            navigator.Backbutton && navigator.Backbutton.goBack();
        }
    }

    async _newItem() {
        const vault = (router.params.vault && app.getVault(router.params.vault)) || undefined;
        await this._createItemDialog.show(vault);
    }

    async _createOrg() {
        const provisioning = app.getAccountProvisioning();
        const feature = provisioning.features.createOrg;
        if (feature.hidden) return;
        if (provisioning.status !== ProvisioningStatus.Active) {
            displayProvisioning(provisioning);
            return;
        }
        if (feature.disabled) {
            alertDisabledFeature(feature);
            return;
        }

        const org = await this._createOrgDialog.show();
        if (org) {
            router.go(`orgs/${org.id}`);
        }
    }

    private _showOfflineAlert() {
        alert(
            $l(
                "It looks like the app cannot connect to the {0} servers right now, probably due " +
                    "to a missing internet connection. You can still access your vaults and even create " +
                    "or edit Vault Items but your changes won't be synchronized until you're back online.",
                process.env.PL_APP_NAME!
            ),
            { type: "warning", title: $l("You're Offline") }
        );
    }

    async _enableBiometricAuth(e: CustomEvent) {
        if (!(await supportsPlatformAuthenticator())) {
            await alert($l("Biometric unlock is not supported on this device."), {
                type: "warning",
                title: $l("Device Not Supported"),
            });
            return;
        }

        const confirmed = await confirm(
            (e.detail && e.detail.message) || $l("Do you want to enable biometric unlock for this device?"),
            $l("Setup"),
            $l("Cancel"),
            {
                title: $l("Biometric Unlock"),
                icon: "fingerprint",
            }
        );

        if (!confirmed) {
            app.forgetMasterKey();
            return;
        }

        let authenticatorId: string | undefined = undefined;

        try {
            authenticatorId = await registerPlatformAuthenticator([AuthPurpose.AccessKeyStore]);
        } catch (e: any) {
            alert(
                $l(
                    "Biometric authentication failed! Canceling Setup. (Reason: {0})",
                    typeof e === "string" ? e : e.message
                ),
                {
                    title: $l("Setup Failed"),
                    type: "warning",
                }
            );
            app.forgetMasterKey();
            return;
        }

        if (app.account!.locked) {
            const password = await prompt($l("Please enter your master password!"), {
                title: $l("Biometric Unlock"),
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

            if (!password) {
                app.forgetMasterKey();
                return;
            }

            await app.unlock(password);
        }

        await app.rememberMasterKey(authenticatorId);

        await alert($l("Biometric unlock activated successfully!"), {
            title: $l("Biometric Unlock"),
            type: "success",
            preventAutoClose: true,
        });
    }

    protected _fieldDragged({
        detail: { event, item, index },
    }: CustomEvent<{ item: VaultItem; index: number; event: DragEvent }>) {
        startFieldDrag(event, item.fields[index]);
    }

    private _scheduleRunAudits = throttle(() => {
        this._maybeRunAudits();
    }, 30000);

    private async _maybeRunAudits() {
        const { vaults } = this.state;
        await auditVaults(vaults, { updateOnlyIfOutdated: true });
    }
}
