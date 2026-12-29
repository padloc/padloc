import { children, verifyTopNavigation } from "./autofill/frame-navigation";
import {
    configureToolbar,
    openToolbarPopup,
    persistentRoute,
    preferredView,
    routeKey,
    viewKey,
    ViewRoute,
} from "./view";
import { passkeyDemoOrigin } from "./passkeys/protocol";
import type { ShortcutAction } from "./autofill/shortcut";
import { chromiumSidePanel, closePanel } from "./autofill/side-panel";
import { LoginPicker, refreshLoginVault } from "./autofill/picker";
import { matchesLogin, loginOrigin } from "@padloc/core/src/autofill";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { FillTransport } from "./autofill/transport";
import { fillWarning } from "./autofill/feedback";
import { LauncherLabels, Role, sidebarPath, isSidebarDestination, SidebarDestination } from "./autofill/protocol";
import { manualRole } from "./autofill/options";
import { translate as $l } from "@padloc/locale/src/translate";
import { toolbarIcon, watchIconTheme } from "./icon-theme";
import { BiometricHandoff } from "./biometric-handoff";
import browser, { Menus, Runtime, Tabs } from "webextension-polyfill";
import { setPlatform } from "@padloc/core/src/platform";
import { App, Settings } from "@padloc/core/src/app";
import { base64ToBytes, bytesToBase64 } from "@padloc/core/src/encoding";
import { uuid } from "@padloc/core/src/util";
import { BackgroundPlatform } from "./background-platform";
import { FetchSender } from "./fetch";
import { isMessage, Message } from "./message";
import { autoLockAlarm, isValidUnlockState, lockDeadline, UnlockStateStore, UnlockState } from "./unlock-state";
import { appAutofillChange, ExtensionSessionStorage, restrictStorageAccess } from "./storage";
import { managePort } from "./passkeys/verification-protocol";
import { LocalVerification } from "./passkeys/local-verification";
import { PasskeyProvider } from "./passkeys/provider";

setPlatform(new BackgroundPlatform());

class ExtensionBackground {
    app = new App(new FetchSender(process.env.PL_SERVER_URL!));
    private _unlockStateStore = new UnlockStateStore(new ExtensionSessionStorage(), browser.alarms);
    private _biometricHandoff = new BiometricHandoff(browser, uuid);
    private _verification = new LocalVerification(
        browser,
        (id) =>
            this._run(async () =>
                (await this._restoreUnlockState())?.unlockId === id ? this.app.account || undefined : undefined
            ),
        () => this.app.remembersMasterKey
    );
    private _passkeys = new PasskeyProvider(
        browser,
        this.app,
        (fn) => this._run(fn),
        async () => (await this._restoreUnlockState())?.unlockId,
        (request) => this._verification.request(request),
        async () => !!this.app.account && this._verification.usesSession(this.app.account)
    );
    private _fills = new FillTransport();
    private _picker = new LoginPicker(
        this.app,
        this._fills,
        this._passkeys,
        (fn) => this._run(fn),
        () => this._restoreUnlockState(),
        () => this._view === "popup"
    );
    private _storedView: unknown;
    private get _view() {
        return preferredView(this._storedView, this.app.settings.extensionInlineAction);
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
    private _fields = new Map<
        string,
        {
            tabId: number;
            windowId: number;
            origin: string;
            vaultId: string;
            itemId: string;
            index: number;
            updated: number;
            revision: string;
            role: Role;
            unlockId: string;
        }
    >();
    private _launcherDocuments = new Map<number, Set<string>>();
    private _warnings = new Map<number, ReturnType<typeof setTimeout>>();
    private _refreshQueued = false;
    private _rememberLauncher(tabId: number, documentId: string) {
        const ids = this._launcherDocuments.get(tabId) || new Set<string>();
        if (ids.size >= 32) ids.clear();
        ids.add(documentId);
        this._launcherDocuments.set(tabId, ids);
    }
    private _darkIcon = false;
    private _queue: Promise<unknown> = Promise.resolve();
    private _ready: Promise<void>;

    constructor() {
        browser.runtime.onConnect.addListener((port) => {
            this._fills.connect(port);
            this._picker.connect(port);
            if (port.name === managePort) {
                const sender = port.sender;
                if (
                    sender?.id !== browser.runtime.id ||
                    sender.tab ||
                    (!this._isSidebar(sender) && sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html"))
                )
                    return port.disconnect();
                const manage = (message: unknown) => {
                    port.onMessage.removeListener(manage);
                    const { accountId, mode } = (message || {}) as { accountId?: unknown; mode?: unknown };
                    if (
                        typeof accountId !== "string" ||
                        (mode !== "session" && mode !== "biometric" && mode !== "password")
                    )
                        return port.disconnect();
                    void this._run(() => this._restoreUnlockState())
                        .then((unlock) =>
                            unlock
                                ? this._verification.request({ unlockId: unlock.unlockId, accountId, port, mode })
                                : false
                        )
                        .catch(() => false)
                        .finally(() => port.disconnect());
                };
                port.onMessage.addListener(manage);
                return;
            }
            this._verification.connect(port);
            this._passkeys.connect(port);
        });
        // Register listeners synchronously on every worker start. Every handler
        // waits for initialization and runs serially to avoid lock/unlock races.
        browser.runtime.onMessage.addListener((msg: unknown, sender: Runtime.MessageSender) => {
            if (
                sender.id === browser.runtime.id &&
                (sender.frameId === 0 ||
                    (process.env.PL_EXTENSION_BROWSER === "chromium" && browser.webNavigation && sender.frameId)) &&
                sender.tab?.id !== undefined &&
                msg &&
                typeof msg === "object" &&
                "type" in msg &&
                ((msg.type === "loginFrame" && sender.frameId) ||
                    msg.type === "inlineLabel" ||
                    msg.type === "openFromField" ||
                    msg.type === "fillShortcut" ||
                    (process.env.PL_EXTENSION_INLINE_PICKER === "1" && msg.type === "beginInline"))
            ) {
                if (msg.type === "loginFrame")
                    return this._frame(sender)
                        .then(Boolean)
                        .catch(() => false);
                if (msg.type === "beginInline")
                    return this._run(() => this._inline(sender, "beginInline")).catch(() => false);
                if (msg.type === "fillShortcut") {
                    if (sender.frameId !== 0) return;
                    if (
                        !("token" in msg) ||
                        typeof msg.token !== "string" ||
                        msg.token.length !== 36 ||
                        !("action" in msg) ||
                        (msg.action !== "username" && msg.action !== "password" && msg.action !== "login")
                    )
                        return;
                    const shortcut = { token: msg.token, action: msg.action } as const;
                    return this._run(() => this._inline(sender, "fillShortcut", shortcut)).catch(() => false);
                }
                if ("destination" in msg && msg.destination !== undefined) {
                    if (
                        process.env.PL_EXTENSION_INLINE_PICKER !== "1" ||
                        msg.type !== "openFromField" ||
                        !isSidebarDestination(msg.destination)
                    )
                        return;
                    return this._inline(sender, msg.type, undefined, msg.destination).catch(() => false);
                }
                return this._inline(sender, msg.type).catch(() => false);
            }
            const sidebar = this._isSidebar(sender);
            if (
                !isMessage(msg) ||
                sender.id !== browser.runtime.id ||
                (!sidebar && sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL("popup.html"))
            ) {
                return;
            }
            if (msg.type === "switchToPopup") {
                if (!sidebar || process.env.PL_EXTENSION_BROWSER !== "chromium" || !chromiumSidePanel?.close) return;
                // The popup requests its unlock state as it loads, so keep
                // this handoff outside the serialized vault queue.
                return this._switchToPopup(msg.windowId).catch(() => false);
            }
            if (["loggedOut", "locked", "unlocked"].includes(msg.type)) {
                this._verification.cancel();
                this._picker.cancel();
                this._viewRoutes.clear();
                this._popupDestinations.clear();
            }
            // popup.html is also a trusted extension page when opened in a
            // browser tab. Content scripts have the host page's sender URL,
            // so the exact extension URL check still excludes them.
            if (msg.type === "completeBiometricHandoff" || msg.type === "abortBiometricHandoff") {
                // Do not hold the serialized state queue while openPopup loads
                // a UI that immediately requests its unlock key from that queue.
                return this._run(async () => {
                    if (msg.type === "abortBiometricHandoff") {
                        const pending = await this._biometricHandoff.abort(msg.token, sender.tab?.id);
                        if (pending && pending.accountId === this.app.account?.id) await this._lock();
                        return pending;
                    }
                    const unlock = await this._restoreUnlockState();
                    if (!unlock || unlock.unlockId !== msg.unlockId) return false;
                    return this._biometricHandoff.complete(msg.token, sender.tab?.id, this.app.account?.id);
                }).then((pending) => (pending ? this._biometricHandoff.reopen(pending) : false));
            }
            return this._run(() => this._handleMessage(msg, sender));
        });
        if (process.env.PL_EXTENSION_BROWSER === "firefox" && browser.sidebarAction?.open) {
            browser.action.onClicked.addListener(() => {
                // Firefox requires this call directly in the toolbar gesture.
                void browser.sidebarAction.open().catch(() => this._reportError());
            });
        }
        browser.tabs.onRemoved.addListener((id) => {
            this._launcherDocuments.delete(id);
            this._popupDestinations.delete(id);
            this._clearWarning(id);
        });
        browser.storage.onChanged.addListener((changes, area) => {
            // The popup may close before its debounced state-changed message.
            if (area !== "local") return;
            if (changes[viewKey] && changes[viewKey].newValue !== changes[viewKey].oldValue) {
                this._storedView = changes[viewKey].newValue;
                void configureToolbar(browser, this._view).catch(() => this._reportError());
                this._refreshLaunchers();
            }
            const state = this.app.state;
            const enabled = appAutofillChange(state, changes);
            if (enabled !== undefined) this.app.settings.extensionAutofillFromApp = enabled;
            const change = changes[`${state.kind}_${state.id}`];
            type StoredState = { settings?: { extensionInline?: unknown; extensionInlineAction?: unknown } };
            const before = (change?.oldValue as StoredState | undefined)?.settings;
            const after = (change?.newValue as StoredState | undefined)?.settings;
            if (
                before?.extensionInline === after?.extensionInline &&
                before?.extensionInlineAction === after?.extensionInlineAction
            )
                return;
            const settings = after ? new Settings().fromRaw(after) : new Settings();
            this.app.settings.extensionInline = settings.extensionInline;
            this.app.settings.extensionInlineAction = settings.extensionInlineAction;
            this._refreshLaunchers();
        });
        browser.tabs.onUpdated.addListener((id, change, tab) => {
            if (!change.url && change.status !== "loading") return;
            this._clearWarning(id);
            this._popupDestinations.delete(id);
            if (!tab.active) return;
            if (tab.windowId !== undefined) this._viewRoutes.delete(tab.windowId);
            this._refresh();
        });
        const invalidateWindow = (windowId: number) => {
            this._viewRoutes.delete(windowId);
            for (const [tabId, pending] of this._popupDestinations)
                if (pending.windowId === windowId) this._popupDestinations.delete(tabId);
            this._picker.cancel(windowId);
        };
        browser.tabs.onActivated.addListener(({ windowId }) => {
            invalidateWindow(windowId);
            this._refresh();
        });
        browser.windows.onRemoved?.addListener(invalidateWindow);
        browser.windows.onFocusChanged?.addListener((windowId) => {
            if (windowId >= 0) this._refresh();
        });
        browser.contextMenus.onClicked.addListener((info: Menus.OnClickData, tab?: Tabs.Tab) => {
            if (info.menuItemId === "openPopup") {
                if (
                    tab?.windowId !== undefined &&
                    this._view === "sidebar" &&
                    chromiumSidePanel &&
                    process.env.PL_EXTENSION_BROWSER === "chromium"
                )
                    void chromiumSidePanel.open({ windowId: tab.windowId }).catch(() => this._reportError());
                else if (tab?.windowId !== undefined && typeof browser.action.openPopup === "function")
                    void openToolbarPopup(browser, tab.windowId).catch(() => this._reportError());
                return;
            }
            if (!tab?.active || info.frameId !== 0 || !info.pageUrl || tab.url !== info.pageUrl) return;
            void this._run(async () => {
                const result = await this._contextMenuClicked(String(info.menuItemId), tab).catch(() => undefined);
                if (result !== "filled") this._warnTab(tab, result ?? "changed");
            }).catch(() => this._reportError());
        });
        browser.alarms.onAlarm.addListener((alarm) => {
            if (alarm.name === autoLockAlarm) {
                this._refresh();
            }
        });
        this._ready = this._initialize();
        void watchIconTheme((dark) => {
            this._darkIcon = dark;
            void this._run(() => this._updateIcon()).catch(() => this._reportError());
        }).catch(() => this._reportError());
        this._refresh();
    }

    private _isSidebar(sender: Runtime.MessageSender) {
        return (
            process.env.PL_EXTENSION_BROWSER !== "safari" &&
            !sender.tab &&
            sender.url?.split("#")[0] === browser.runtime.getURL(sidebarPath)
        );
    }

    private async _switchToPopup(windowId: number) {
        await this._ready;
        if (!(await browser.windows.get(windowId)).focused) return false;
        await configureToolbar(browser, "popup");
        await closePanel(windowId);
        if (!(await browser.windows.get(windowId)).focused) return false;
        await openToolbarPopup(browser, windowId);
        return true;
    }

    private _refreshLaunchers() {
        this._launcherDocuments.clear();
        // Background tabs refresh when they become visible. Send no site or vault data.
        void browser.tabs
            .query({ active: true })
            .then((tabs) => {
                for (const tab of tabs) {
                    if (
                        tab.id !== undefined &&
                        tab.url &&
                        (tab.url.startsWith("https://") || passkeyDemoOrigin(tab.url))
                    )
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
            .catch(() => this._reportError());
    }

    private async _frame(sender: Runtime.MessageSender) {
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

    private async _inline(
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
            (shortcut && passkeyDemoOrigin(url)) ||
            !origin ||
            (loginOrigin(sender.url) || passkeyDemoOrigin(sender.url)) !== origin ||
            (documentLifecycle && documentLifecycle !== "active") ||
            (sender.frameId === 0 && url !== sender.url && !(await verifyTopNavigation(sender, url)))
        )
            return false;
        const sidebar = process.env.PL_EXTENSION_BROWSER === "chromium" ? chromiumSidePanel : undefined;
        if (operation === "openFromField") {
            if (!tab.active || tab.url !== url || tab.windowId === undefined) return false;
            // Do not await storage or tab queries here. Chrome needs the original
            // gesture. Only a document cleared to show the icon can use it.
            const authorized =
                documentId &&
                this._launcherDocuments.get(tab.id)?.has(documentId) &&
                this.app.settings.extensionInline !== "never";
            if ((destination || sender.frameId) && !authorized) return false;
            if (authorized && !sender.frameId) this._launcherDocuments.get(tab.id)?.delete(documentId!);
            if (sidebar && authorized && this._view === "sidebar") {
                try {
                    await sidebar.open({ windowId: tab.windowId });
                    return "sidebar";
                } catch {
                    // A disabled panel or a lost gesture can still use the popup.
                }
            }
        }
        const frame = sender.frameId ? await this._frame(sender) : undefined;
        if (sender.frameId && !frame) return false;
        await this._ready;
        const { extensionInline } = this.app.settings;
        const useSidebar = sidebar && documentId && this._view === "sidebar";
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
                const token = await this._picker.grant(active, documentId, frame);
                if (token && sidebar) this._rememberLauncher(tab.id, documentId);
                return token;
            }
            const result = await this._picker
                .shortcut(active, shortcut.token, shortcut.action)
                .catch(() => "changed" as const);
            if (result === "partial" || result === "changed") this._warnTab(active, result);
            return result;
        }
        if (operation === "inlineLabel") {
            if ((useSidebar || frame) && documentId) this._rememberLauncher(tab.id, documentId);
            if (process.env.PL_EXTENSION_INLINE_PICKER === "1") {
                return {
                    visibility: "always",
                    expand: extensionInline === "click" ? "click" : "focus",
                    setup: frame ? "" : $l("Add Authenticator in Padloc"),
                    shortcuts: !frame && !passkeyDemoOrigin(origin) && (await this._picker.shortcutsEnabled(origin)),
                    open: $l("Show autofill options"),
                } satisfies LauncherLabels;
            }
            return {
                visibility: extensionInline === "click" ? "always" : extensionInline,
                setup: frame ? "" : $l("Add Authenticator in Padloc"),
                shortcuts: !frame && !passkeyDemoOrigin(origin) && (await this._picker.shortcutsEnabled(origin)),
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
            const unlock = await this._unlockStateStore.read();
            if (!unlock || !isValidUnlockState(unlock, this.app.account?.id)) return false;
            pending = {
                url,
                windowId: active.windowId,
                unlockId: unlock.unlockId,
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

    private async _initialize() {
        await restrictStorageAccess();
        const saved = await browser.storage.local.get([viewKey, routeKey]);
        const legacy = saved[routeKey];
        if (legacy && typeof legacy === "object" && "kind" in legacy && legacy.kind === "routerstate") {
            await browser.storage.local.set({ [routeKey]: persistentRoute(legacy) });
        }
        await this.app.load(false);
        this._storedView = saved[viewKey];
        await configureToolbar(browser, this._view).catch(() => this._reportError());
    }

    private _run<T>(fn: () => Promise<T>): Promise<T> {
        const result = this._queue.then(async () => {
            await this._ready;
            return fn();
        });
        this._queue = result.catch(() => {});
        return result;
    }

    private _reportError() {
        // Do not log messages or unlock state data, which can contain secrets.
        console.error("Padloc background operation failed.");
    }

    private _refresh() {
        if (this._refreshQueued) return;
        this._refreshQueued = true;
        this._run(async () => {
            this._refreshQueued = false;
            await this._restoreUnlockState();
            await this._update();
        }).catch(() => this._reportError());
    }

    private async _restoreUnlockState(): Promise<UnlockState | null> {
        const unlockState = await this._unlockStateStore.read();
        if (!unlockState) {
            if (!this.app.state.locked) {
                await this._lock(false);
            }
            return null;
        }
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this._lock(false);
            return null;
        }
        try {
            if (this.app.state.locked) {
                // The popup already synchronizes. Restoring a worker must not
                // start a second sync that could race a lock or a popup save.
                await this.app.unlockWithMasterKey(base64ToBytes(unlockState.masterKey), false);
            }
            // Crypto/storage operations can outlast the deadline too.
            if (!isValidUnlockState(unlockState, this.app.account?.id)) {
                await this._lock(false);
                return null;
            }
        } catch (e) {
            await this._lock(false);
            return null;
        }
        await this._unlockStateStore.schedule(unlockState);
        return unlockState;
    }

    private async _lock(includeLockedRequests = true) {
        this._viewRoutes.clear();
        this._picker.cancel();
        this._verification.cancel();
        this._passkeys.cancelAll(includeLockedRequests);
        await this._biometricHandoff.cancel();
        await this._unlockStateStore.clear();
        await this.app.lock();
        await browser.runtime.sendMessage({ type: "unlockStateCleared" }).catch(() => {});
        await this._update();
    }

    private async _rememberUnlock(accountId: string, masterKey: string) {
        const unlockState = new UnlockState({
            unlockId: await uuid(),
            accountId,
            masterKey,
            lastActivity: Date.now(),
            expiresAt: null,
        });
        if (!(await this._touch(unlockState))) return;
        await this._update();
        return unlockState.unlockId;
    }

    private async _touch(unlockState: UnlockState) {
        // An awaited browser API can resume after sleep, past the old deadline.
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this._lock();
            return null;
        }
        unlockState.lastActivity = Date.now();
        unlockState.expiresAt = lockDeadline(this.app.settings, unlockState.lastActivity);
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this._lock();
            return null;
        }
        await this._unlockStateStore.write(unlockState);
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this._lock();
            return null;
        }
        return unlockState;
    }

    private async _handleMessage(msg: Message, sender: Runtime.MessageSender) {
        switch (msg.type) {
            case "startBiometricHandoff":
                if (process.env.PL_EXTENSION_BROWSER !== "firefox" || sender.tab) return false;
                await this.app.load(false);
                if (!this.app.account || !this.app.remembersMasterKey) return false;
                return this._biometricHandoff.start(msg.windowId, this.app.account.id);
            case "focusBiometricHandoff":
                return this._biometricHandoff.focus(msg.token, sender.tab?.id, this.app.account?.id);
            case "validateBiometricHandoff":
                return this._biometricHandoff.valid(msg.token, sender.tab?.id, this.app.account?.id);
            case "locked":
            case "loggedOut":
                await this._lock();
                await this.app.load(false);
                break;
            case "unlocked": {
                if (
                    msg.handoffToken !== undefined &&
                    !(await this._biometricHandoff.valid(msg.handoffToken, sender.tab?.id, this.app.account?.id))
                )
                    return null;
                // The popup saves its encrypted snapshot before sending this.
                await this.app.load(false);
                if (!this.app.account || this.app.account.id !== msg.accountId) {
                    return null;
                }
                await this.app.unlockWithMasterKey(base64ToBytes(msg.masterKey), false);
                const id = await this._rememberUnlock(msg.accountId, msg.masterKey);
                if (id) void browser.runtime.sendMessage({ type: "unlockStateAvailable" }).catch(() => {});
                return id ? { id } : null;
            }
            case "requestMasterKey": {
                const unlockState = await this._restoreUnlockState();
                if (!unlockState) {
                    return null;
                }
                if (!this._isSidebar(sender) && !(await this._touch(unlockState))) {
                    return null;
                }
                return { id: unlockState.unlockId, masterKey: unlockState.masterKey };
            }
            case "rememberViewRoute":
            case "takeViewRoute": {
                const sidebar = this._isSidebar(sender);
                if (sender.tab || (!sidebar && sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html")))
                    return;
                const { windowId, unlockId } = msg;
                if ((await this._restoreUnlockState())?.unlockId !== unlockId) return;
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
                const unlock = await this._restoreUnlockState();
                if (
                    unlock?.unlockId !== msg.unlockId ||
                    !tab.active ||
                    tab.url !== link.url ||
                    tab.windowId !== link.windowId ||
                    Date.now() >= link.expires
                )
                    return;
                if (typeof link.destination === "string") return link.destination;
                const itemId = await this._picker.resolveInlineItem(
                    msg.tabId,
                    link.destination.itemToken,
                    msg.unlockId
                );
                return itemId ? { itemId } : undefined;
            }
            case "resolveInlineItem":
                if (!this._isSidebar(sender)) return null;
                return this._picker.resolveInlineItem(msg.tabId, msg.token, msg.unlockId);
            case "validateUnlock":
                return (await this._restoreUnlockState())?.unlockId === msg.unlockId;
            case "activity": {
                const unlockState = await this._restoreUnlockState();
                // A delayed popup message cannot revive an expired/older unlock state.
                if (!unlockState || unlockState.unlockId !== msg.unlockId) {
                    return false;
                }
                return !!(await this._touch(unlockState));
            }
            case "state-changed": {
                await this.app.load(false);
                const unlockState = await this._restoreUnlockState();
                if (unlockState) {
                    unlockState.expiresAt = lockDeadline(this.app.settings, unlockState.lastActivity);
                    if (!isValidUnlockState(unlockState, this.app.account?.id)) {
                        await this._lock();
                    } else {
                        await this._unlockStateStore.write(unlockState);
                    }
                }
                this._refreshLaunchers();
                break;
            }
            default:
                return;
        }
        await this._update();
    }

    private async _getActiveTab() {
        const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
        return tab || null;
    }

    private async _contextMenuClicked(menuItemId: string, tab: Tabs.Tab) {
        const ref = this._fields.get(menuItemId);
        if (
            !ref ||
            ref.tabId !== tab.id ||
            ref.windowId !== tab.windowId ||
            !tab.url ||
            loginOrigin(tab.url) !== ref.origin ||
            (await this._restoreUnlockState())?.unlockId !== ref.unlockId
        )
            return;
        const session = await this._fills.prepare(tab, { role: ref.role });
        if (!session) return;
        try {
            if (!(await refreshLoginVault(this.app, ref.vaultId))) return;
            const lookup = () =>
                passkeyVaults(this.app)
                    .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                    ?.items.get(ref.itemId);
            const item = lookup();
            if (!item || item.updated.getTime() !== ref.updated || !matchesLogin(item, session.origin)) return;
            const field = item.fields[ref.index];
            if (!field || manualRole(field.type) !== ref.role) return;
            const value = await field.transform();
            const unlock = await this._restoreUnlockState();
            if (!value || !unlock || unlock.unlockId !== ref.unlockId) return;
            const outcome = await session.deliver(
                { values: { [ref.role]: value } },
                unlock.expiresAt,
                () => lookup() === item && isValidUnlockState(unlock, this.app.account?.id)
            );
            if (outcome === "filled") await this.app.updateLastUsed(item).catch(() => {});
            return outcome;
        } finally {
            session.close();
        }
    }

    private _clearWarning(tabId: number) {
        clearTimeout(this._warnings.get(tabId));
        this._warnings.delete(tabId);
    }

    // Shortcuts and the context menu have no picker in which to show an error.
    // Give feedback in browser chrome without exposing any details to the page.
    private _warnTab(tab: Tabs.Tab, result: "partial" | "changed") {
        const tabId = tab.id;
        if (tabId === undefined) return;
        this._clearWarning(tabId);
        const { title, message } = fillWarning(result);
        this._warnings.set(
            tabId,
            setTimeout(() => {
                this._clearWarning(tabId);
                void browser.action.setBadgeText({ tabId, text: "" }).catch(() => {});
                void browser.action.setTitle({ tabId, title: "" }).catch(() => {});
                this._refresh();
            }, 6000)
        );
        void browser.action.setBadgeText({ tabId, text: "!" }).catch(() => {});
        void browser.action.setTitle({ tabId, title: [title, message].join(" — ") }).catch(() => {});
    }

    private _updateIcon() {
        return browser.action.setIcon(toolbarIcon(!!this.app.account, this._darkIcon));
    }

    private async _update() {
        const tab = await this._getActiveTab();
        const count = tab?.url ? await this.app.state.index.matchUrl(tab.url) : 0;
        if (tab?.id !== undefined && !this._warnings.has(tab.id)) {
            await browser.action.setBadgeText({
                tabId: tab.id,
                text: count && this.app.settings.extensionBadge ? count.toString() : "",
            });
            await browser.action.setTitle({ tabId: tab.id, title: "" });
        }
        // Safari controls the badge color; tolerate hosts without the color API.
        await browser.action.setBadgeBackgroundColor?.({ color: "#ff6666" });
        await this._updateIcon();
        await browser.action.setTitle({
            title: this.app.account ? process.env.PL_APP_NAME || "" : $l("Please Log In"),
        });
        this._fields.clear();
        await browser.contextMenus.removeAll();
        if (!count || !this.app.state.loggedIn) {
            return;
        }
        if (this.app.state.locked) {
            const canOpenPopup = typeof browser.action.openPopup === "function";
            await browser.contextMenus.create({
                id: "openPopup",
                title: canOpenPopup
                    ? $l("Matching items: {0}", String(count))
                    : $l("Matching items: {0} (unlock to view)", String(count)),
                enabled: canOpenPopup,
                contexts: ["editable"],
            });
        } else {
            const origin = tab?.url && loginOrigin(tab.url);
            const unlock = await this._unlockStateStore.read();
            if (
                tab?.id === undefined ||
                tab.windowId === undefined ||
                !origin ||
                !unlock ||
                !isValidUnlockState(unlock, this.app.account?.id)
            )
                return;
            for (const vault of passkeyVaults(this.app)) {
                for (const item of vault.items) {
                    if (!matchesLogin(item, origin) || !item.fields.some((field) => manualRole(field.type))) continue;
                    // The browser keeps context menus across MV3 worker restarts.
                    // Reconstruct the same opaque reference only for the same
                    // unlock, tab, site and item revision.
                    const binding = JSON.stringify([
                        unlock.unlockId,
                        tab.id,
                        tab.windowId,
                        origin,
                        vault.id,
                        vault.revision,
                        item.id,
                        item.updated.getTime(),
                    ]);
                    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(binding));
                    const parentId = "item/" + bytesToBase64(new Uint8Array(digest));
                    await browser.contextMenus.create({ id: parentId, title: item.name, contexts: ["editable"] });
                    for (const [index, field] of item.fields.entries()) {
                        const role = manualRole(field.type);
                        if (!role || !field.value) continue;
                        const id = parentId + "/" + index + "/" + role;
                        this._fields.set(id, {
                            tabId: tab.id,
                            windowId: tab.windowId,
                            origin,
                            vaultId: vault.id,
                            revision: vault.revision,
                            itemId: item.id,
                            index,
                            updated: item.updated.getTime(),
                            role,
                            unlockId: unlock.unlockId,
                        });
                        await browser.contextMenus.create({ parentId, id, title: field.name, contexts: ["editable"] });
                    }
                }
            }
        }
    }
}

new ExtensionBackground();
