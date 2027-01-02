import browser, { Tabs } from "webextension-polyfill";
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { App } from "@padloc/app/src/elements/app";
import type { ItemSuggestions } from "../lib/autofill/item-actions";
import { activeTabOrigin, setActiveTab, tabIcon } from "../lib/active-tab";
import { preferences } from "../lib/preferences";
import { extensionView, isSidebar } from "../globals";
import { Sidebar } from "../lib/sidebar";
import { pickerOrigin } from "../lib/autofill/options";
import { offerSetup } from "../elements/totp-dialog";
import { canAutofill, isItemDetail, tabSuggestions, type ActiveTabActions } from "../lib/autofill/list";
import { ListSession } from "../lib/autofill/list-session";
import type { FieldFocus, SidebarNavigation } from "../lib/autofill/protocol";

interface SuggestionBindings {
    unlockId(): string | undefined;
    checkSidebar(): Promise<boolean>;
    selecting(): boolean;
    update(suggestions?: ItemSuggestions): void;
    showMatches(destination?: SidebarNavigation): void;
    firstPasskeyMatch(): void;
}

type Host = ReactiveControllerHost & Pick<App, "app" | "router" | "classList" | "isConnected">;

export class SuggestionsController implements ReactiveController {
    private _sidebar?: Sidebar;
    private _listSession?: ListSession;
    private _activeTabActions?: ActiveTabActions;
    private _rendered?: ItemSuggestions;
    private _tabFavicon?: string;
    private _generation = 0;

    constructor(private readonly host: Host, private readonly view: SuggestionBindings) {
        host.addController(this);
    }

    hostConnected() {
        browser.storage.onChanged.addListener(this._onSettingsChanged);
        this.host.router.addEventListener("route-changed", this._routeChanged);
    }

    hostDisconnected() {
        browser.storage.onChanged.removeListener(this._onSettingsChanged);
        this.host.router.removeEventListener("route-changed", this._routeChanged);
        this.stop();
    }

    // The bottom navigation, menu and item list share a single lookup per render.
    hostUpdate() {
        this._rendered = this._itemSuggestions;
    }

    hostUpdated() {
        this.view.update(this._rendered);
    }

    get favicon() {
        return this._rendered?.summary.favicon;
    }

    private _routeChanged = () => {
        const { path } = this.host.router;
        // Current Tab and All Vaults share the same page and differ only by filter.
        this.host.requestUpdate();
        if (isItemDetail(path)) this._listSession?.openDetail(path.slice("items/".length));
    };

    private _setTab(tab: Tabs.Tab) {
        setActiveTab(tab.url);
        this._tabFavicon = activeTabOrigin
            ? tabIcon(
                  activeTabOrigin,
                  tab.favIconUrl,
                  process.env.PL_EXTENSION_BROWSER === "chromium" ? browser.runtime.getURL("_favicon/") : undefined
              )
            : undefined;
    }

    private get _itemSuggestions() {
        return tabSuggestions(this.host.app, activeTabOrigin, this._activeTabActions, this._tabFavicon);
    }

    get hasMatches() {
        return !!this._itemSuggestions?.items.length;
    }

    get hasActions() {
        return !!this._activeTabActions;
    }

    rebind() {
        this._listSession?.rebind();
    }

    private _current(id: string) {
        return this.host.isConnected && this.view.unlockId() === id && !this.host.app.state.locked;
    }

    stop() {
        this._generation++;
        this._rendered = undefined;
        setActiveTab(undefined);
        this._tabFavicon = undefined;
        this._savedCode = undefined;
        this._sidebar?.stop();
        this._sidebar = undefined;
        this._listSession?.close();
        this._listSession = undefined;
        this._activeTabActions = undefined;
        this.host.requestUpdate();
    }

    private _connectList(id: string, tab: Tabs.Tab, field?: FieldFocus) {
        this._listSession?.close();
        if (!this._current(id) || !tab.url || !pickerOrigin(tab.url)) return;
        const current = (detailItemId?: string, verifying = false): boolean =>
            this._listSession === session &&
            this._current(id) &&
            !this.view.selecting() &&
            (verifying || !this.host.classList.contains("dialog-open")) &&
            canAutofill(this.host.router.path, this.host.router.params, detailItemId);
        const session: ListSession = new ListSession(
            this.host.app,
            id,
            tab,
            field,
            (actions) => {
                if (this._listSession !== session) return;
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
                const firstPasskeyMatch = actions?.additionalItems.length && !this.hasMatches;
                this._activeTabActions = actions;
                this.host.requestUpdate();
                if (firstPasskeyMatch) this.view.firstPasskeyMatch();
            },
            current,
            () => {
                if (this._listSession !== session || !this._current(id)) return;
                if (field) void this._sidebar?.refresh();
                else if (this.host.router.params.host || isItemDetail(this.host.router.path))
                    this._connectList(id, tab);
            },
            field
                ? (role, detailItemId) => {
                      let active = true;
                      void this.view.checkSidebar().then((valid) => {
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
        let previous: Tabs.Tab | undefined;
        const sidebar = (this._sidebar = new Sidebar(
            id,
            (tab, destination) => {
                if (!this._current(id)) return;
                if (!destination && previous && previous.id === tab.id && previous.url === tab.url) {
                    if (previous.favIconUrl !== tab.favIconUrl) {
                        previous = tab;
                        this._setTab(tab);
                        this.host.requestUpdate();
                    }
                    return;
                }
                const initial = !previous;
                previous = tab;
                this._setTab(tab);
                if (!initial || !preservePage || destination) this.view.showMatches(destination);
                this.host.app.publish();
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

    async start(id: string, preservePage = false) {
        if (!this._current(id) || location.search) return;
        if (isSidebar) {
            this.stop();
            if (document.hidden) return;
            void this.view.checkSidebar();
            return this._startSidebar(id, preservePage);
        }
        // A popup can close or start a newer probe while the browser is replying.
        const generation = ++this._generation;
        const current = () => generation === this._generation && this._current(id);
        const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
        if (!tab || !current()) return;
        const destination =
            process.env.PL_EXTENSION_INLINE_PICKER === "1"
                ? ((await browser.runtime.sendMessage({ type: "popupDestination", tabId: tab.id, unlockId: id })) as
                      | SidebarNavigation
                      | undefined)
                : undefined;
        if (!current()) return;
        this._setTab(tab);
        if (!preservePage || destination) this.view.showMatches(destination ?? undefined);
        this.host.app.publish();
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
        const generation = this._generation;
        const current = () =>
            generation === this._generation &&
            this._current(id) &&
            !this.view.selecting() &&
            !/\/(edit|new)$/.test(this.host.router.path);
        const saved = await offerSetup(this.host.app, tab, id, current);
        if (!saved || !current()) return;
        this._savedCode = { ...saved, tabId: tab.id, url: tab.url, expires: Date.now() + 5000 };
        this.view.showMatches("showSuggestions");
        if (isSidebar) void this._sidebar?.refresh();
        else this._connectList(id, tab);
    }

    private _onSettingsChanged = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
        if (area !== "local" || location.search) return;
        const changed = preferences.update(changes);
        if (!changed) return;
        if (extensionView) extensionView.preferred = preferences.current.openPadlocIn;
        if (!changed.includes("extensionAutofillFromApp")) {
            this.host.app.publish();
            return;
        }
        this._savedCode = undefined;
        this._listSession?.close();
        this.host.app.publish();
        if (this._sidebar) void this._sidebar.refresh();
        else if (!isSidebar) {
            const id = this.view.unlockId();
            if (id) void this.start(id, true);
        }
    };
}
