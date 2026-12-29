import { configureToolbar, openToolbarPopup, persistentRoute, routeKey } from "./view";
import { chromiumSidePanel } from "./autofill/side-panel";
import { LoginActions, refreshLoginVault } from "./autofill/login-actions";
import { LoginPicker } from "./autofill/picker";
import { credentialVaults, manualRole, matchesLogin, loginOrigin } from "@padloc/core/src/autofill";
import { FillTransport } from "./autofill/transport";
import { fillWarning } from "./autofill/feedback";
import { Role, isSidebarDestination } from "./autofill/protocol";
import { translate as $l } from "@padloc/locale/src/translate";
import { toolbarIcon, watchIconTheme } from "./icon-theme";
import { BiometricHandoff } from "./biometric-handoff";
import browser, { Menus, Runtime, Tabs } from "webextension-polyfill";
import { setPlatform } from "@padloc/core/src/platform";
import { App } from "@padloc/core/src/app";
import { base64ToBytes, bytesToBase64 } from "@padloc/core/src/encoding";
import { uuid } from "@padloc/core/src/util";
import { BackgroundPlatform } from "./background-platform";
import { FetchSender } from "./fetch";
import { isMessage, Message } from "./message";
import { autoLockAlarm, isValidUnlockState } from "./unlock-state";
import { preferences } from "./preferences";
import { restrictStorageAccess } from "./storage";
import { managePort } from "./passkeys/verification-protocol";
import { LocalVerification } from "./passkeys/local-verification";
import { PasskeyProvider } from "./passkeys/provider";
import { VaultSession } from "./vault-session";
import { WorkerNavigation } from "./worker-navigation";

setPlatform(new BackgroundPlatform());

class ExtensionBackground {
    app = new App(new FetchSender(process.env.PL_SERVER_URL!));
    private _session = new VaultSession(
        this.app,
        async (all) => {
            this._navigation.clear();
            this._picker.cancel();
            this._verification.cancel();
            this._passkeys.cancelAll(all);
            await this._biometricHandoff.cancel();
        },
        () => this._update()
    );
    private _biometricHandoff = new BiometricHandoff(browser, uuid);
    private _verification = new LocalVerification(
        browser,
        (id) =>
            this._run(async () =>
                (await this._session.restore())?.unlockId === id ? this.app.account || undefined : undefined
            ),
        () => this.app.remembersMasterKey
    );
    private _passkeys = new PasskeyProvider(
        browser,
        this.app,
        (fn) => this._run(fn),
        async () => (await this._session.restore())?.unlockId,
        (request) => this._verification.request(request),
        async () => !!this.app.account && this._verification.usesSession(this.app.account)
    );
    private _fills = new FillTransport();
    private _picker = new LoginPicker(
        new LoginActions(
            this.app,
            this._fills,
            this._passkeys,
            (fn) => this._run(fn),
            () => this._session.restore()
        )
    );
    private get _view() {
        return preferences.current.openPadlocIn;
    }

    private _navigation = new WorkerNavigation(
        this._picker,
        this._session,
        () => this._ready,
        (tab, result) => this._warnTab(tab, result),
        () => this._reportError()
    );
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
    private _warnings = new Map<number, ReturnType<typeof setTimeout>>();
    private _refreshQueued = false;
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
                    (!this._navigation.isSidebar(sender) &&
                        sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html"))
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
                    void this._run(() => this._session.restore())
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
                    return this._navigation
                        .frame(sender)
                        .then(Boolean)
                        .catch(() => false);
                if (msg.type === "beginInline")
                    return this._run(() => this._navigation.inline(sender, "beginInline")).catch(() => false);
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
                    return this._run(() => this._navigation.inline(sender, "fillShortcut", shortcut)).catch(
                        () => false
                    );
                }
                if ("destination" in msg && msg.destination !== undefined) {
                    if (
                        process.env.PL_EXTENSION_INLINE_PICKER !== "1" ||
                        msg.type !== "openFromField" ||
                        !isSidebarDestination(msg.destination)
                    )
                        return;
                    return this._navigation.inline(sender, msg.type, undefined, msg.destination).catch(() => false);
                }
                return this._navigation.inline(sender, msg.type).catch(() => false);
            }
            const sidebar = this._navigation.isSidebar(sender);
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
                return this._navigation.switchToPopup(msg.windowId).catch(() => false);
            }
            if (["loggedOut", "locked", "unlocked"].includes(msg.type)) {
                this._verification.cancel();
                this._picker.cancel();
                this._navigation.clear();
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
                        if (pending && pending.accountId === this.app.account?.id) await this._session.lock();
                        return pending;
                    }
                    const unlock = await this._session.restore();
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
            this._navigation.removeTab(id);
            this._clearWarning(id);
        });
        browser.storage.onChanged.addListener((changes, area) => {
            // The popup may close before its debounced state-changed message.
            if (area !== "local") return;
            const changed = preferences.update(changes);
            if (!changed) return;
            if (changed.includes("openPadlocIn"))
                void configureToolbar(browser, this._view).catch(() => this._reportError());
            if (changed.includes("extensionBadge")) this._refresh();
            if (changed.includes("openPadlocIn") || changed.includes("extensionInline"))
                this._navigation.refreshLaunchers();
        });
        browser.tabs.onUpdated.addListener((id, change, tab) => {
            if (!change.url && change.status !== "loading") return;
            this._clearWarning(id);
            this._navigation.removeTab(id);
            if (!tab.active) return;
            if (tab.windowId !== undefined) this._navigation.invalidateWindow(tab.windowId);
            this._refresh();
        });
        const invalidateWindow = (windowId: number) => {
            this._navigation.invalidateWindow(windowId);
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

    private async _initialize() {
        await restrictStorageAccess();
        await preferences.load(browser.storage.local, this.app.state);
        const saved = await browser.storage.local.get(routeKey);
        const legacy = saved[routeKey];
        if (legacy && typeof legacy === "object" && "kind" in legacy && legacy.kind === "routerstate") {
            await browser.storage.local.set({ [routeKey]: persistentRoute(legacy) });
        }
        await this.app.load(false);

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
            await this._session.restore();
            await this._update();
        }).catch(() => this._reportError());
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
                await this._session.lock();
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
                const id = await this._session.remember(msg.accountId, msg.masterKey);
                if (id) void browser.runtime.sendMessage({ type: "unlockStateAvailable" }).catch(() => {});
                return id ? { id } : null;
            }
            case "requestMasterKey": {
                const unlockState = await this._session.restore();
                if (!unlockState) {
                    return null;
                }
                if (!this._navigation.isSidebar(sender) && !(await this._session.touch(unlockState))) {
                    return null;
                }
                return { id: unlockState.unlockId, masterKey: unlockState.masterKey };
            }
            case "rememberViewRoute":
            case "takeViewRoute":
            case "popupDestination":
            case "resolveInlineItem":
                return this._navigation.route(msg, sender);
            case "validateUnlock":
                return (await this._session.restore())?.unlockId === msg.unlockId;
            case "activity": {
                const unlockState = await this._session.restore();
                // A delayed popup message cannot revive an expired/older unlock state.
                if (!unlockState || unlockState.unlockId !== msg.unlockId) {
                    return false;
                }
                return !!(await this._session.touch(unlockState));
            }
            case "state-changed": {
                await this._session.reload();
                this._navigation.refreshLaunchers();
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
            (await this._session.restore())?.unlockId !== ref.unlockId
        )
            return;
        const session = await this._fills.prepare(tab, { role: ref.role });
        if (!session) return;
        try {
            if (!(await refreshLoginVault(this.app, ref.vaultId))) return;
            const lookup = () =>
                credentialVaults(this.app)
                    .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                    ?.items.get(ref.itemId);
            const item = lookup();
            if (!item || item.updated.getTime() !== ref.updated || !matchesLogin(item, session.origin)) return;
            const field = item.fields[ref.index];
            if (!field || manualRole(field.type) !== ref.role) return;
            const value = await field.transform();
            const unlock = await this._session.restore();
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
                text: count && preferences.current.extensionBadge ? count.toString() : "",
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
            const unlockId = await this._session.currentId();
            if (tab?.id === undefined || tab.windowId === undefined || !origin || !unlockId) return;
            for (const vault of credentialVaults(this.app)) {
                for (const item of vault.items) {
                    if (!matchesLogin(item, origin) || !item.fields.some((field) => manualRole(field.type))) continue;
                    // The browser keeps context menus across MV3 worker restarts.
                    // Reconstruct the same opaque reference only for the same
                    // unlock, tab, site and item revision.
                    const binding = JSON.stringify([
                        unlockId,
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
                            unlockId,
                        });
                        await browser.contextMenus.create({ parentId, id, title: field.name, contexts: ["editable"] });
                    }
                }
            }
        }
    }
}

new ExtensionBackground();
