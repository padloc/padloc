import browser, { Tabs } from "webextension-polyfill";
import { html } from "lit";
import { state } from "lit/decorators.js";
import { App } from "@padloc/app/src/elements/app";
import { matchingSiteIcon } from "@padloc/app/src/elements/item-icon";
import type { ItemSuggestions } from "@padloc/app/src/lib/item-autofill";
import { preferences } from "./preferences";
import { Sidebar, isSidebar, viewButton, extensionView } from "./sidebar";
import { pickerOrigin } from "./autofill/options";
import { offerSetup } from "./autofill/totp-dialog";
import { canAutofill, isItemDetail, tabSuggestions, type ActiveTabActions } from "./autofill/list";
import { ListSession } from "./autofill/list-session";
import type { FieldFocus, SidebarNavigation } from "./autofill/protocol";

// Active-tab UI and navigation. The extension app owns unlock and authentication.
export abstract class SuggestionView extends App {
    protected _unlockId?: string;
    protected abstract _checkSidebar: () => Promise<boolean>;

    private _sidebar?: Sidebar;

    protected _listSession?: ListSession;

    @state()
    private _activeTabActions?: ActiveTabActions;

    protected get _itemSuggestions() {
        return tabSuggestions(this.app, this._activeTabActions);
    }

    protected _renderMenuItems(suggestions?: ItemSuggestions) {
        const url = this.state.context.browser?.url;
        if (!url || !suggestions?.items.length) return { host: undefined };
        const hostname = new URL(url).hostname.replace(/^www\./, "");
        return {
            host: html`
                ${matchingSiteIcon(url)}
                <div class="stretch ellipsis">${hostname}</div>
                <div class="small subtle">${suggestions.items.length}</div>
            `,
        };
    }

    protected _extraNavigationAction(wide = false): ReturnType<typeof viewButton> {
        return viewButton(wide);
    }

    protected _stopSidebar() {
        this._savedCode = undefined;
        this._sidebar?.stop();
        this._sidebar = undefined;
        this._listSession?.close();
        this._listSession = undefined;
        this._activeTabActions = undefined;
    }

    private _browsingAll = false;

    protected _openVaults() {
        this._closeMenu();
        this._browsingAll = false;
        this._items?.resetList();
        const matches = this._itemSuggestions?.items.length;
        this.go("items", matches ? { host: "true" } : {});

        // A popup probe can expire while browsing another view. The sidebar
        // keeps its own live subscription to the active document.
        if (!isSidebar && !this._activeTabActions && this.router.path === "items") void this._offerLogin();
    }

    private _showMatches(destination?: SidebarNavigation) {
        // Never interrupt edits, multi-select or a dialog in progress.
        if (/\/(edit|new)$/.test(this.router.path) || this._items?.selecting || this.classList.contains("dialog-open"))
            return;
        this._browsingAll = destination === "browseItems" || destination === "createItem";
        if (destination) {
            this._closeMenu();
            this._items?.resetList();
        }
        if (typeof destination === "object") {
            // The detail view's Back button keeps the current list filter.
            if (this.app.getItem(destination.itemId))
                this.router.go(`items/${encodeURIComponent(destination.itemId)}`, { host: "true" }, true);
        } else if (this._browsingAll) {
            this.router.go("items", {}, true);
            if (destination === "createItem") void this._newItem();
        } else if (destination || this._itemSuggestions?.items.length) this.router.go("items", { host: "true" }, true);
        else if (this.router.params.host) this.router.go("items", {}, true);
    }

    private _connectList(id: string, tab: Tabs.Tab, field?: FieldFocus) {
        this._listSession?.close();
        if (this._unlockId !== id || this.app.state.locked || !tab.url || !pickerOrigin(tab.url)) return;
        const current = (detailItemId?: string, verifying = false): boolean =>
            this._listSession === session &&
            this._unlockId === id &&
            !this.app.state.locked &&
            !this._items?.selecting &&
            (verifying || !this.classList.contains("dialog-open")) &&
            canAutofill(this.router.path, this.router.params, detailItemId);
        const session: ListSession = new ListSession(
            this.app,
            id,
            tab,
            field,
            (actions) => {
                if (this._listSession !== session || !this._items) return;
                // On return from setup, reveal the saved field once, only if
                // the fresh list already authorizes a fill for this exact code.
                const code = this._savedCode;
                if (actions && code) {
                    this._savedCode = undefined;
                    if (code.tabId === tab.id && code.url === tab.url && Date.now() < code.expires) {
                        for (const [item, row] of actions.rows) {
                            if (item.id !== code.itemId || item.updated.getTime() !== code.updated) continue;
                            const field = item.fields[code.index];
                            if (row.fields.has(field)) {
                                for (const other of actions.rows.values()) other.suggested = undefined;
                                row.suggested = field;
                            }
                        }
                    }
                }
                const firstPasskeyMatch = actions?.additionalItems.length && !this._itemSuggestions?.items.length;
                this._activeTabActions = actions;
                if (
                    firstPasskeyMatch &&
                    !this._browsingAll &&
                    this.router.path === "items" &&
                    !this.router.params.search
                )
                    this.router.go("items", { host: "true" }, true);
            },
            current,
            () => {
                if (this._listSession !== session || this._unlockId !== id || this.app.state.locked) return;
                if (field) void this._sidebar?.refresh();
                else if (this.router.params.host || isItemDetail(this.router.path)) this._connectList(id, tab);
            },
            field
                ? (role, detailItemId) => {
                      let active = true;
                      void this._checkSidebar().then((valid) => {
                          if (valid && active && current(detailItemId) && preferences.current.extensionAutofillFromApp)
                              this._sidebar?.highlight(field.token, role);
                      });
                      return () => {
                          active = false;
                          this._sidebar?.highlight(field.token);
                      };
                  }
                : undefined
        );
        this._listSession = session;
    }

    private _startSidebar(id: string, preservePage = false) {
        this._stopSidebar();
        let previous: Tabs.Tab | undefined;
        const sidebar = (this._sidebar = new Sidebar(
            id,
            (tab, destination) => {
                if (this._unlockId !== id || this.app.state.locked) return;
                if (!destination && previous && previous.id === tab.id && previous.url === tab.url) return;
                const initial = !previous;
                previous = tab;
                const url = tab.url && /^https?:/.test(tab.url) ? new URL(tab.url).origin : undefined;
                this.app.state.context.browser = { url };
                if (!initial || !preservePage || destination) this._showMatches(destination);
                this.app.publish();
                void this._offerSetup(id, tab);
            },
            (tab, field) => {
                this._listSession?.close();
                if (field && tab) this._connectList(id, tab, field);
            },
            (token, focused) => this._listSession?.setPageFocus(token, focused)
        ));
        void sidebar.start();
    }

    protected async _takeViewRoute() {
        const id = this._unlockId;
        if (!id || !extensionView || location.search || this.app.state.locked) return;
        const route = await extensionView.takeRoute(id).catch(() => undefined);
        if (route && id === this._unlockId && !this.app.state.locked) return route;
    }

    protected async _offerLogin(preservePage?: boolean) {
        const id = this._unlockId;
        if (!id || location.search || this.app.state.locked) return;
        // A browser may show an existing sidebar document instead of loading
        // a new one. Pick up the switch there as well as on initial load.
        if (isSidebar && preservePage === undefined) {
            const route = await this._takeViewRoute();
            if (id !== this._unlockId || this.app.state.locked) return;
            if (route) {
                this.router.go(route.path, route.params, true);
                preservePage = true;
            }
        }
        if (preservePage) this._browsingAll = !this.router.params.host;
        if (isSidebar) {
            void this._checkSidebar();
            return this._startSidebar(id, preservePage);
        }
        const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
        if (!tab || this._unlockId !== id || this.app.state.locked) return;
        this.app.state.context.browser = {
            url: tab.url && /^https?:/.test(tab.url) ? new URL(tab.url).origin : undefined,
        };
        const destination =
            process.env.PL_EXTENSION_INLINE_PICKER === "1"
                ? ((await browser.runtime.sendMessage({ type: "popupDestination", tabId: tab.id, unlockId: id })) as
                      | SidebarNavigation
                      | undefined)
                : undefined;
        if (this._unlockId !== id || this.app.state.locked) return;
        if (!preservePage || destination) this._showMatches(destination ?? undefined);
        this.app.publish();
        this._connectList(id, tab);
        void this._offerSetup(id, tab);
    }

    private _savedCode?: {
        itemId: string;
        updated: number;
        index: number;
        tabId?: number;
        url?: string;
        expires: number;
    };
    private async _offerSetup(id: string, tab: Tabs.Tab) {
        const current = () =>
            this._unlockId === id &&
            !this.app.state.locked &&
            !this._items?.selecting &&
            !/\/(edit|new)$/.test(this.router.path);
        const saved = await offerSetup(this.app, tab, id, current);
        if (!saved) return;
        this._savedCode = { ...saved, tabId: tab.id, url: tab.url, expires: Date.now() + 5000 };
        this._showMatches("showSuggestions");
        if (isSidebar) void this._sidebar?.refresh();
        else this._connectList(id, tab);
    }

    protected _onSettingsChanged = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
        if (area !== "local" || location.search) return;
        const changed = preferences.update(changes);
        if (!changed) return;
        if (extensionView) extensionView.preferred = preferences.current.openPadlocIn;
        if (!changed.includes("extensionAutofillFromApp")) {
            this.app.publish();
            return;
        }
        this._savedCode = undefined;
        this._listSession?.close();
        this.app.publish();
        if (this._sidebar) void this._sidebar.refresh();
        else if (!isSidebar) void this._offerLogin(true);
    };
}
