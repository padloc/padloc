import { children, verifyTopNavigation } from "../lib/autofill/frame-navigation";
import type { ViewRoute } from "../lib/view";
import { testSite } from "../lib/autofill/test-site";
import { createSidebarApi, openToolbarPopup } from "../lib/sidebar-api";
import { LoginPicker } from "./autofill/picker";
import { pickerOrigin } from "../lib/autofill/options";
import { LauncherLabels, sidebarPath, type ShortcutAction, SidebarDestination } from "../lib/autofill/protocol";
import { translate as $l } from "@padloc/locale/src/translate";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { Message } from "../lib/message";
import { preferences } from "../lib/preferences";
import { VaultSession } from "./vault-session";

// A handoff is a one-shot link bound to its destination window, tab and unlock.
export class WorkerNavigation {
    readonly sidebar = createSidebarApi(browser);

    constructor(
        private _picker: LoginPicker,
        private _session: VaultSession,
        private ready: () => Promise<void>,
        private warnTab: (tab: Tabs.Tab, result: "partial" | "changed") => void,
        private reportError: () => void
    ) {}

    clear() {
        this._viewRoutes.clear();
        this._popupDestinations.clear();
    }

    removeTab(id: number) {
        this._launcherDocuments.delete(id);
        this._popupDestinations.delete(id);
    }

    invalidateWindow(windowId: number) {
        this._viewRoutes.delete(windowId);
        for (const [tabId, pending] of this._popupDestinations)
            if (pending.windowId === windowId) this._popupDestinations.delete(tabId);
    }

    private _viewRoutes = new Map<number, { sidebar: boolean; unlockId: string; expires: number; route: ViewRoute }>();
    private _popupDestinations = new Map<
        number,
        {
            url: string;
            windowId: number;
            unlockId: string;
            expires: number;
            destination: SidebarDestination;
        }
    >();
    private _launcherDocuments = new Map<number, Set<string>>();
    private _rememberLauncher(tabId: number, documentId: string) {
        const ids = this._launcherDocuments.get(tabId) || new Set<string>();
        if (ids.size >= 32) ids.clear();
        ids.add(documentId);
        this._launcherDocuments.set(tabId, ids);
    }
    isSidebar(sender: Runtime.MessageSender) {
        return !!this.sidebar && !sender.tab && sender.url?.split("#")[0] === browser.runtime.getURL(sidebarPath);
    }

    async switchToPopup(windowId: number) {
        const sidebar = this.sidebar;
        if (!sidebar?.switchViaWorker || !sidebar.close) return false;
        await this.ready();
        if (!(await browser.windows.get(windowId)).focused) return false;
        await sidebar.configureToolbar(false);
        await sidebar.close(windowId);
        if (!(await browser.windows.get(windowId)).focused) return false;
        await openToolbarPopup(browser, windowId);
        return true;
    }

    refreshLaunchers() {
        this._launcherDocuments.clear();
        // Background tabs refresh when they become visible. Send no site or vault data.
        void browser.tabs
            .query({ active: true })
            .then((tabs) => {
                for (const tab of tabs) {
                    if (tab.id !== undefined && tab.url && (tab.url.startsWith("https://") || testSite(tab.url)))
                        void browser.tabs
                            .sendMessage(
                                tab.id,
                                { type: "refreshLauncher" },
                                browser.webNavigation && process.env.PL_EXTENSION_BROWSER === "chromium"
                                    ? {}
                                    : { frameId: 0 }
                            )
                            .catch(() => {});
                }
            })
            .catch(() => this.reportError());
    }

    async frame(sender: Runtime.MessageSender) {
        const { documentId, origin, documentLifecycle } = sender as Runtime.MessageSender & {
            documentId?: string;
            origin?: string;
            documentLifecycle?: string;
        };
        if (!sender.tab || !sender.frameId || !documentId || documentLifecycle !== "active") return;
        return (await children(sender.tab)).find(
            (frame) =>
                frame.documentId === documentId &&
                frame.frameId === sender.frameId &&
                frame.url === sender.url &&
                frame.origin === origin
        );
    }

    async inline(
        sender: Runtime.MessageSender,
        operation: string,
        shortcut?: { token: string; action: ShortcutAction },
        destination?: SidebarDestination
    ) {
        const { tab } = sender;
        const url = tab?.url ?? (sender.frameId === 0 ? sender.url : undefined);
        const { origin, documentId, documentLifecycle } = sender as Runtime.MessageSender & {
            origin?: string;
            documentId?: string;
            documentLifecycle?: string;
        };
        if (
            !tab ||
            tab.id === undefined ||
            !url ||
            !sender.url ||
            (shortcut && testSite(url)) ||
            !origin ||
            pickerOrigin(sender.url) !== origin ||
            (documentLifecycle && documentLifecycle !== "active") ||
            (sender.frameId === 0 && url !== sender.url && !(await verifyTopNavigation(sender, url)))
        )
            return false;
        const sidebar = this.sidebar?.canOpenFromPage ? this.sidebar : undefined;
        if (operation === "openFromField") {
            if (!tab.active || tab.url !== url || tab.windowId === undefined) return false;
            // Do not await storage or tab queries here. Chrome needs the original
            // gesture. Only a document cleared to show the icon can use it.
            const authorized =
                documentId &&
                this._launcherDocuments.get(tab.id)?.has(documentId) &&
                preferences.current.extensionInline !== "never";
            if ((destination || sender.frameId) && !authorized) return false;
            if (authorized && !sender.frameId) this._launcherDocuments.get(tab.id)?.delete(documentId!);
            if (sidebar && authorized && preferences.current.openPadlocIn === "sidebar") {
                try {
                    await sidebar.open(tab.windowId);
                    return "sidebar";
                } catch {
                    // A disabled panel or a lost gesture can still use the popup.
                }
            }
        }
        const frame = sender.frameId ? await this.frame(sender) : undefined;
        if (sender.frameId && !frame) return false;
        await this.ready();
        const { extensionInline } = preferences.current;
        const useSidebar = sidebar && documentId && preferences.current.openPadlocIn === "sidebar";
        if (
            (extensionInline !== "always" && extensionInline !== "focus" && extensionInline !== "click") ||
            (!useSidebar && !browser.action.openPopup)
        )
            return false;
        if (process.env.PL_EXTENSION_BROWSER === "firefox") {
            const { version } = await browser.runtime.getBrowserInfo();
            if (!(parseInt(version, 10) >= 149)) return false;
        }
        if (shortcut || operation === "beginInline") {
            if (!tab.active || tab.url !== url || tab.windowId === undefined) return false;
            const active = await browser.tabs.get(tab.id);
            if (
                !active.active ||
                active.url !== url ||
                active.windowId !== tab.windowId ||
                !(await browser.windows.get(tab.windowId)).focused
            )
                return false;
            if (!shortcut) {
                if (!documentId || documentLifecycle !== "active") return false;
                const token = await this._picker.inline.grant(active, documentId, frame);
                if (token && sidebar) this._rememberLauncher(tab.id, documentId);
                return token;
            }
            const result = await this._picker.actions
                .shortcut(active, shortcut.token, shortcut.action)
                .catch(() => "changed" as const);
            if (result === "partial" || result === "changed") this.warnTab(active, result);
            return result;
        }
        if (operation === "inlineLabel") {
            if ((useSidebar || frame) && documentId) this._rememberLauncher(tab.id, documentId);
            if (process.env.PL_EXTENSION_INLINE_PICKER === "1") {
                return {
                    visibility: "always",
                    expand: extensionInline === "click" ? "click" : "focus",
                    setup: frame ? "" : $l("Add Authenticator in Padloc"),
                    shortcuts: !frame && !testSite(origin) && (await this._picker.actions.shortcutsEnabled(origin)),
                    open: $l("Show autofill options"),
                } satisfies LauncherLabels;
            }
            return {
                visibility: extensionInline === "click" ? "always" : extensionInline,
                setup: frame ? "" : $l("Add Authenticator in Padloc"),
                shortcuts: !frame && !testSite(origin) && (await this._picker.actions.shortcutsEnabled(origin)),
                open: useSidebar ? $l("Open in sidebar") : $l("Open Padloc"),
            } satisfies LauncherLabels;
        }
        // Also handles cold worker restarts after the launcher was rendered.
        const active = await browser.tabs.get(tab.id);
        if (
            !browser.action.openPopup ||
            !active.active ||
            active.url !== url ||
            active.windowId === undefined ||
            active.windowId !== tab.windowId ||
            !(await browser.windows.get(active.windowId)).focused
        )
            return false;
        const tabId = tab.id;
        let pending;
        if (destination) {
            const unlockId = await this._session.currentId();
            if (!unlockId) return false;
            pending = {
                url,
                windowId: active.windowId,
                unlockId,
                expires: Date.now() + 5000,
                destination,
            };
            this._popupDestinations.set(tabId, pending);
            const link = pending;
            setTimeout(() => {
                if (this._popupDestinations.get(tabId) === link) this._popupDestinations.delete(tabId);
            }, 5000);
        }
        try {
            await openToolbarPopup(browser, active.windowId);
            return true;
        } catch {
            if (this._popupDestinations.get(tabId) === pending) this._popupDestinations.delete(tabId);
            return false;
        }
    }

    async route(
        msg: Extract<
            Message,
            { type: "rememberViewRoute" | "takeViewRoute" | "popupDestination" | "resolveInlineItem" }
        >,
        sender: Runtime.MessageSender
    ) {
        switch (msg.type) {
            case "rememberViewRoute":
            case "takeViewRoute": {
                const sidebar = this.isSidebar(sender);
                if (sender.tab || (!sidebar && sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html")))
                    return;
                const { windowId, unlockId } = msg;
                if ((await this._session.restore())?.unlockId !== unlockId) return;
                // Only an explicit switch overrides automatic suggestions. Keep
                // search and item context in memory for the opposite view once.
                if (msg.type === "rememberViewRoute") {
                    const route = { path: msg.path, params: msg.params };
                    const entry = { sidebar: !sidebar, unlockId, route, expires: Date.now() + 5000 };
                    this._viewRoutes.set(windowId, entry);
                    setTimeout(() => {
                        if (this._viewRoutes.get(windowId) === entry) this._viewRoutes.delete(windowId);
                    }, 5000);
                    return true;
                }
                const entry = this._viewRoutes.get(windowId);
                if (entry?.sidebar !== sidebar || entry.unlockId !== unlockId) return;
                this._viewRoutes.delete(windowId);
                if (entry.expires > Date.now()) return entry.route;
                return;
            }
            case "popupDestination": {
                if (sender.tab || sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html")) return;
                const link = this._popupDestinations.get(msg.tabId);
                if (!link || link.unlockId !== msg.unlockId) return;
                this._popupDestinations.delete(msg.tabId);
                const tab = await browser.tabs.get(msg.tabId);
                const unlock = await this._session.restore();
                if (
                    unlock?.unlockId !== msg.unlockId ||
                    !tab.active ||
                    tab.url !== link.url ||
                    tab.windowId !== link.windowId ||
                    Date.now() >= link.expires
                )
                    return;
                if (typeof link.destination === "string") return link.destination;
                const itemId = await this._picker.inline.resolveInlineItem(
                    msg.tabId,
                    link.destination.itemToken,
                    msg.unlockId
                );
                return itemId ? { itemId } : undefined;
            }
            case "resolveInlineItem":
                if (!this.isSidebar(sender)) return null;
                return this._picker.inline.resolveInlineItem(msg.tabId, msg.token, msg.unlockId);
        }
    }
}
