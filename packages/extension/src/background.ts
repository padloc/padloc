import { translate as $l } from "@padloc/locale/src/translate";
import { toolbarIcon, watchIconTheme } from "./icon-theme";
import { BiometricHandoff } from "./biometric-handoff";
import browser, { Menus, Runtime } from "webextension-polyfill";
import { setPlatform } from "@padloc/core/src/platform";
import { App } from "@padloc/core/src/app";
import { base64ToBytes } from "@padloc/core/src/encoding";
import { uuid } from "@padloc/core/src/util";
import { BackgroundPlatform } from "./background-platform";
import { FetchSender } from "./fetch";
import { isMessage, Message, messageTab } from "./message";
import { autoLockAlarm, isValidUnlockState, lockDeadline, UnlockStateStore, UnlockState } from "./unlock-state";
import { ExtensionSessionStorage } from "./storage";
import { PasskeyProvider } from "./passkeys/provider";

setPlatform(new BackgroundPlatform());

class ExtensionBackground {
    app = new App(new FetchSender(process.env.PL_SERVER_URL!));
    private _unlockStateStore = new UnlockStateStore(new ExtensionSessionStorage(), browser.alarms);
    private _biometricHandoff = new BiometricHandoff(browser, uuid);
    private _passkeys = new PasskeyProvider(
        browser,
        this.app,
        (fn) => this._run(fn),
        async () => (await this._restoreUnlockState())?.unlockId
    );
    private _darkIcon = false;
    private _queue: Promise<unknown> = Promise.resolve();
    private _ready: Promise<void>;

    constructor() {
        browser.runtime.onConnect.addListener((port) => this._passkeys.connect(port));
        // Register listeners synchronously on every worker start. Every handler
        // waits for initialization and runs serially to avoid lock/unlock races.
        browser.runtime.onMessage.addListener((msg: unknown, sender: Runtime.MessageSender) => {
            if (
                !isMessage(msg) ||
                sender.id !== browser.runtime.id ||
                sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL("popup.html")
            ) {
                return;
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
        browser.tabs.onUpdated.addListener(() => this._refresh());
        browser.tabs.onActivated.addListener(() => this._refresh());
        browser.contextMenus.onClicked.addListener((info: Menus.OnClickData) => {
            this._run(async () => {
                await this._restoreUnlockState();
                await this._contextMenuClicked(info.menuItemId as string);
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
        // Chrome supports explicitly restricting access; Firefox's session area
        // is already restricted and does not expose setAccessLevel.
        const sessionStorage = browser.storage.session as typeof browser.storage.session & {
            setAccessLevel?: (options: { accessLevel: string }) => Promise<void>;
        };
        await sessionStorage.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
        await this.app.load(false);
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
        this._run(async () => {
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
                return id ? { id } : null;
            }
            case "requestMasterKey": {
                const unlockState = await this._restoreUnlockState();
                if (!unlockState) {
                    return null;
                }
                if (!(await this._touch(unlockState))) {
                    return null;
                }
                return { id: unlockState.unlockId, masterKey: unlockState.masterKey };
            }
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

    private async _contextMenuClicked(menuItemId: string) {
        if (menuItemId === "openPopup") {
            await browser.action.openPopup?.();
            return;
        }
        if (this.app.state.locked) {
            return;
        }
        const match = menuItemId.match(/^item\/([^\/]+)\/(\d+)$/);
        if (!match) {
            return;
        }
        const [, id, ind] = match;
        const item = this.app.getItem(id);
        if (!item) return;
        const field = item.item.fields[parseInt(ind, 10)];
        if (!field) {
            return;
        }
        const value = await field.transform();
        // TOTP calculation can be asynchronous: check expiry again before fill.
        if (await this._restoreUnlockState()) {
            await messageTab({ type: "fillActive", value });
            await this.app.updateLastUsed(item.item);
        }
    }

    private async _getCountForTab() {
        const tab = await this._getActiveTab();
        return tab?.url ? this.app.state.index.matchUrl(tab.url) : 0;
    }

    private _updateIcon() {
        return browser.action.setIcon(toolbarIcon(!!this.app.account, this._darkIcon));
    }

    private async _update() {
        const count = await this._getCountForTab();
        await browser.action.setBadgeText({ text: count && this.app.settings.extensionBadge ? count.toString() : "" });
        // Safari controls the badge color; tolerate hosts without the color API.
        await browser.action.setBadgeBackgroundColor?.({ color: "#ff6666" });
        await this._updateIcon();
        await browser.action.setTitle({
            title: this.app.account ? process.env.PL_APP_NAME || "" : $l("Please Log In"),
        });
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
            const tab = await this._getActiveTab();
            const items = tab?.url ? this.app.getItemsForUrl(tab.url) : [];
            for (const { item } of items) {
                await browser.contextMenus.create({ id: `item/${item.id}`, title: item.name, contexts: ["editable"] });
                for (const [index, field] of item.fields.entries()) {
                    await browser.contextMenus.create({
                        parentId: `item/${item.id}`,
                        id: `item/${item.id}/${index}`,
                        title: field.name,
                        contexts: ["editable"],
                    });
                }
            }
        }
    }
}

new ExtensionBackground();
