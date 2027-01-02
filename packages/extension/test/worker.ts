import { strict as assert } from "assert";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { runInContext, runInNewContext } from "vm";
import { JSDOM } from "jsdom";
import { Account, UnlockedAccount } from "@padloc/core/src/account";
import { generatePasskey } from "@padloc/core/src/passkeys/authenticator";
import { activatedCeremonyPort, ceremonyPort, pageChannel } from "../src/lib/passkeys/protocol";
import { AuthInfo } from "@padloc/core/src/api";
import { AppState } from "@padloc/core/src/app";
import { Vault } from "@padloc/core/src/vault";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { Session } from "@padloc/core/src/session";
import { StubPlatform, setPlatform } from "@padloc/core/src/platform";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { autoLockAlarm, unlockStateKey } from "../src/background/unlock-state";

if (Number(process.versions.node.split(".")[0]) < 18) {
    throw new Error("Worker bundle tests require Node.js 18+ for stable WebCrypto support.");
}
const browserTarget = process.env.PL_EXTENSION_BROWSER || "chromium";
const isSafari = browserTarget === "safari";

const extensionScheme = isSafari
    ? "safari-web-extension"
    : browserTarget === "firefox"
    ? "moz-extension"
    : "chrome-extension";
const buildDirectory =
    process.env.PL_EXTENSION_TEST_DIR ||
    resolve(__dirname, browserTarget === "chromium" ? "../dist" : `../dist-${browserTarget}`);
const harbor = process.env.PL_EXTENSION_HARBOR === "1";
// Assert the requested build, so an accidentally omitted picker cannot skip its own tests.
const inlinePicker = browserTarget === "chromium" && (process.env.PL_EXTENSION_INLINE_PICKER ?? "1") === "1";
const webcrypto = require("crypto").webcrypto;
Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
const { WebCryptoProvider } = require("@padloc/app/src/lib/crypto");

function event() {
    const listeners: Array<(...args: any[]) => any> = [];
    return {
        listeners,
        addListener: (listener: (...args: any[]) => any) => listeners.push(listener),
        removeListener: (listener: (...args: any[]) => any) => {
            const index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        },
        emit: (...args: any[]) => listeners.map((listener) => listener(...args)),
    };
}

function storageArea(data: Record<string, any>) {
    const access = { trustedOnly: false, readBeforeRestriction: false };
    return {
        access,
        get: async (keys?: string | string[] | null) => {
            if (!access.trustedOnly) access.readBeforeRestriction = true;
            const selected = keys == null ? Object.keys(data) : typeof keys === "string" ? [keys] : keys;
            return JSON.parse(
                JSON.stringify(Object.fromEntries(selected.filter((key) => key in data).map((key) => [key, data[key]])))
            );
        },
        set: async (items: Record<string, unknown>) => Object.assign(data, JSON.parse(JSON.stringify(items))),
        remove: async (key: string) => {
            delete data[key];
        },
        setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => {
            assert.equal(accessLevel, "TRUSTED_CONTEXTS");
            await Promise.resolve();
            access.trustedOnly = true;
        },
    };
}

// Execute the production bundle without window, document, XMLHttpRequest or
// chunk loaders. Every start gets a fresh JS global and real WebCrypto.
function startWorker(
    local: Record<string, any>,
    session: Record<string, any>,
    clock: { now: number },
    rejectLocalAccess = false
) {
    const alarms = new Map<string, { when: number }>();
    const menus = new Map<string, any>();
    const notifications: any[] = [],
        fills: any[] = [],
        previews: any[] = [];
    const tab = { id: 1, windowId: 2, active: true, url: "https://example.com/login" };
    let action = "login";
    let focused: string | undefined = "username";
    let allowText = false;
    let request: unknown;
    let badge = "";
    let fillResult = "filled";
    const toolbar: boolean[] = [];
    const browser = {
        runtime: {
            id: "padloc-test",
            getBrowserInfo: async () => ({ version: "150" }),
            getURL: (path: string) => `${extensionScheme}://padloc-test/${path}`,
            onMessage: event(),
            onConnect: event(),
            sendMessage: async (msg: unknown) => {
                notifications.push(msg);
            },
        },
        storage: { local: storageArea(local), session: storageArea(session), onChanged: event() },
        sidePanel: {
            open: async (_options: { windowId: number }) => {},
            close: async (_options: { windowId: number }) => {},
            onClosed: event(),
            setPanelBehavior: async ({ openPanelOnActionClick }: { openPanelOnActionClick: boolean }) => {
                toolbar.push(openPanelOnActionClick);
            },
        },
        sidebarAction: {
            open: async () => {},
            toggle: async () => {},
            isOpen: async (_details: { windowId: number }) => false,
        },
        alarms: {
            onAlarm: event(),
            clear: async (name: string) => alarms.delete(name),
            create: async (name: string, info: { when: number }) => {
                alarms.set(name, info);
            },
        },
        tabs: {
            onRemoved: event(),
            onUpdated: event(),
            onActivated: event(),
            query: async () => [tab],
            get: async () => tab,
            sendMessage: async (id: number, msg: any, options: any): Promise<boolean | number[][] | undefined> => {
                assert.equal(id, 1);
                assert.equal(options.frameId, msg.testFrame?.frameId ?? 0);
                if (msg.type === "refreshLauncher") {
                    notifications.push(msg);
                    return;
                }
                assert.equal(msg.type, "prepareFill");
                assert.equal(msg.values, undefined);
                const onMessage = event();
                browser.runtime.onConnect.emit({
                    name: "padloc-fill:" + msg.token,
                    sender: {
                        id: "padloc-test",
                        frameId: 0,
                        tab,
                        url: tab.url,
                        origin: new URL(tab.url).origin,
                        documentLifecycle: "active",
                        documentId: "top-document",
                        ...msg.testFrame,
                    },
                    onDisconnect: event(),
                    onMessage,
                    postMessage: (data: any) => {
                        if (data.verifyPasskey) return onMessage.emit("verificationReady");
                        if ("preview" in data) return previews.push(data);
                        fills.push(data.values || data.assertion);
                        onMessage.emit(fillResult);
                    },
                    disconnect: () => {},
                });
                onMessage.emit({
                    action: msg.role || action,
                    focused,
                    allowText,
                    request,
                    documentUrl: msg.testDocumentUrl ?? msg.testFrame?.url ?? tab.url,
                });
                return true;
            },
        },
        windows: {
            onFocusChanged: event(),
            get: async () => ({ focused: true }),
            getLastFocused: async () => ({ id: tab.windowId }),
            remove: async (_id: number) => {},
            update: async (_id: number, _options: unknown) => ({}),
        },
        contextMenus: {
            onClicked: event(),
            removeAll: async () => menus.clear(),
            create: async (menu: { id: string }) => {
                menus.set(menu.id, menu);
            },
        },
        action: {
            onClicked: event(),
            setPopup: async ({
                popup,
                windowId,
                tabId,
            }: {
                popup: string | null;
                windowId?: number;
                tabId?: number;
            }) => {
                if (windowId === undefined && tabId === undefined) toolbar.push(popup === "");
            },
            setBadgeText: async ({ text }: { text: string }) => {
                badge = text;
            },
            setBadgeBackgroundColor: async () => {},
            setIcon: async () => {},
            setTitle: async () => {},
            openPopup: async (_options?: { windowId: number }) => {},
        },
    };
    if (isSafari) {
        delete (browser.action as Partial<typeof browser.action>).setBadgeBackgroundColor;
        delete (browser.action as Partial<typeof browser.action>).openPopup;
        delete (browser.storage.local as Partial<typeof browser.storage.local>).setAccessLevel;
        delete (browser.storage.session as Partial<typeof browser.storage.session>).setAccessLevel;
    }
    if (rejectLocalAccess) {
        browser.storage.local.setAccessLevel = async () => {
            throw new Error("Cannot restrict local storage");
        };
    }
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const errors: unknown[] = [];
    const context: Record<string, any> = {
        browser,
        chrome: browser,
        crypto: webcrypto,
        AbortController,
        atob,
        btoa,
        TextEncoder,
        TextDecoder,
        URL,
        navigator: { userAgent: "Chrome/127.0", language: "en" },
        console: { ...console, error: (...args: unknown[]) => errors.push(args) },
        Date: class extends Date {
            static now() {
                return clock.now;
            }
        },
        setTimeout: (fn: () => void, delay: number) => {
            const timer = setTimeout(fn, Math.max(0, delay));
            timers.add(timer);
            return timer;
        },
        clearTimeout,
    };
    context.self = context;
    runInNewContext(readFileSync(resolve(buildDirectory, "background.js"), "utf8"), context);
    const sender = { id: browser.runtime.id, url: browser.runtime.getURL("popup.html") };
    return {
        browser,
        alarms,
        toolbar,
        menus,
        notifications,
        fills,
        previews,
        errors,
        setRequest: (value: unknown) => (request = value),
        setManualText: (allowed: boolean) => (allowText = allowed),
        setAction: (value: string) => (action = value),
        setFocused: (value: string | undefined) => (focused = value),
        setFillResult: (value: string) => (fillResult = value),
        get badge() {
            return badge;
        },
        message: (msg: unknown, source: unknown = sender) => browser.runtime.onMessage.listeners[0](msg, source),
        stop: () => timers.forEach(clearTimeout),
    };
}

describe("built MV3 worker lifecycle", function () {
    this.timeout(20000);
    let local: Record<string, any>, session: Record<string, any>, clock: { now: number };
    let worker: ReturnType<typeof startWorker>, masterKey: string, stateKey: string;
    const unlock = () => worker.message({ type: "unlocked", masterKey, accountId: "test-account" });
    const requestKey = () => worker.message({ type: "requestMasterKey" });
    const flush = () => worker.message({ type: "activity", unlockId: "old-unlock" });

    before(async () => {
        setPlatform(Object.assign(new StubPlatform(), { crypto: new WebCryptoProvider() }));
        const account = new Account();
        account.id = "test-account";
        account.email = "mv3@example.com";
        await account.initialize("a test-only master password");
        masterKey = bytesToBase64(account.masterKey!);
        const vault = new Vault();
        vault.id = "test-vault";
        vault.name = "My Vault";
        await vault.unlock(account as UnlockedAccount);
        const item = new VaultItem({
            id: "test-item",
            name: "Example Login",
            passkeys: [
                (await generatePasskey({ rpId: "example.com", userName: "Example key", userHandle: "AQ" })).passkey,
            ],
            fields: [
                new Field({ type: FieldType.Username, name: "Username", value: "test-login" }),
                new Field({ type: FieldType.Password, name: "Password", value: "test-only-secret" }),
                new Field({ type: FieldType.Url, name: "URL", value: "https://example.com" }),
                new Field({ type: FieldType.Url, name: "URL", value: "https://multiple.example" }),
                new Field({ type: FieldType.Totp, name: "Code", value: "JBSWY3DPEHPK3PXP" }),
            ],
        });
        vault.items.update(item);
        const passwordOnly = new VaultItem({
            id: "password-only",
            name: "Legacy login",
            fields: [
                new Field({ type: FieldType.Text, name: "Username", value: "private text" }),
                new Field({ type: FieldType.Password, name: "Password", value: "legacy-secret" }),
                new Field({ type: FieldType.Url, name: "URL", value: "https://example.org" }),
            ],
        });
        vault.items.update(passwordOnly);
        const emailLogin = new VaultItem({
            id: "email-login",
            name: "Email login",
            fields: [
                new Field({ type: FieldType.Email, name: "Email", value: "demo@example.test" }),
                new Field({ type: FieldType.Password, name: "Password", value: "email-secret" }),
                new Field({ type: FieldType.Url, name: "URL", value: "https://email.example" }),
                new Field({ type: FieldType.Url, name: "URL", value: "https://multiple.example" }),
            ],
        });
        vault.items.update(emailLogin);
        if (inlinePicker || harbor) {
            const userName = "alex@example.test";
            vault.items.update(
                new VaultItem({
                    id: "harbor",
                    name: "Harbor Demo",
                    passkeys: [(await generatePasskey({ rpId: "localhost", userName, userHandle: "Ag" })).passkey],
                    fields: [
                        new Field({ type: FieldType.Url, value: "http://localhost:3219" }),
                        new Field({ type: FieldType.Username, name: "Username", value: userName }),
                        new Field({ type: FieldType.Password, name: "Password", value: "harbor-password" }),
                        new Field({ type: FieldType.Totp, name: "Other", value: "JBSWY3DPEHPK3PXP" }),
                        new Field({
                            type: FieldType.Totp,
                            name: "Demo code",
                            value: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
                        }),
                    ],
                })
            );
        }
        await vault.commit();
        account.mainVault = { id: vault.id };
        const state = new AppState();
        state.account = account;
        state.vaults = [vault];
        state.session = Object.assign(new Session(), {
            id: "test-login",
            account: account.id,
            key: new Uint8Array(32),
        });

        await state.index.fromItems([item, passwordOnly, emailLogin]);
        stateKey = `${state.kind}_${state.id}`;
        local = { [stateKey]: state.toRaw() };
        session = {};
        clock = { now: Date.now() };
        worker = startWorker(local, session, clock);
    });
    after(() => worker?.stop());

    it("allows one automatic vault prompt per recent trusted button click in the isolated bridge", () => {
        const listeners: Record<string, (event?: any) => void> = {};
        const window = { addEventListener: (name: string, fn: () => void) => (listeners[name] = fn) };
        const origin = "https://example.com";
        const activation = { isActive: true };
        let now = 100;
        const names: string[] = [];
        class Element {
            matches() {
                return true;
            }
        }
        const runtime = {
            id: "test",
            connect({ name }: { name: string }) {
                names.push(name);
                return { onMessage: event(), onDisconnect: event(), postMessage() {}, disconnect() {} };
            },
        };
        runInNewContext(readFileSync(resolve(buildDirectory, "passkey-bridge.js"), "utf8"), {
            window,
            Element,
            atob,
            btoa,
            chrome: { runtime },
            browser: { runtime },
            location: { origin },
            navigator: { userActivation: activation },
            document: { hasFocus: () => true, hidden: false },
            performance: { now: () => now },
        });
        const click = (isTrusted = true) =>
            listeners.click({ isTrusted, button: 0, composedPath: () => [new Element()] });
        const request = () => {
            const data = {
                channel: pageChannel,
                id: webcrypto.randomUUID(),
                request: { operation: "get", challenge: "AQID", allowCredentials: [], promptForUnlock: true },
            };
            for (const type of ["request", "cancel"])
                listeners.message({ source: window, origin, data: { ...data, type } });
            return names.pop();
        };
        assert.equal(request(), ceremonyPort);
        click(false);
        assert.equal(request(), ceremonyPort);
        click();
        assert.equal(request(), activatedCeremonyPort);
        assert.equal(request(), ceremonyPort);
        click();
        now += 3000;
        assert.equal(request(), ceremonyPort);
        click();
        listeners.blur();
        assert.equal(request(), ceremonyPort);
        click();
        activation.isActive = false;
        assert.equal(request(), ceremonyPort);
    });

    it("only requires server support for registration, before prompting for unlock", async () => {
        for (const supported of [false, true]) {
            const authInfo = supported ? new AuthInfo({ serverCapabilities: ["passkeys"] }).toRaw() : null;
            const instance = startWorker({ [stateKey]: { ...local[stateKey], authInfo } }, {}, clock);
            let tabChecks = 0;
            // Stop at the active tab check, just before opening the approval window.
            Object.assign(instance.browser.tabs, {
                get: async () => {
                    tabChecks++;
                    return { active: false };
                },
            });
            try {
                for (const request of [
                    {
                        operation: "create",
                        userHandle: "AQ",
                        userName: "user",
                        excludeCredentials: [],
                        credProps: false,
                    },
                    { operation: "get", allowCredentials: [] },
                ]) {
                    const onMessage = event();
                    const reply = new Promise<any>((postMessage) => {
                        instance.browser.runtime.onConnect.emit({
                            name: ceremonyPort,
                            sender: {
                                id: "padloc-test",
                                frameId: 0,
                                tab: { id: 1 },
                                origin: "https://example.com",
                                url: "https://example.com/login",
                                documentLifecycle: "active",
                            },
                            onMessage,
                            onDisconnect: event(),
                            postMessage,
                            disconnect: () => {},
                        });
                    });
                    onMessage.emit({ ...request, rpId: "example.com", challenge: "AQID" });
                    assert.equal((await reply).status, "native");
                    assert.equal(tabChecks, Number(supported) + Number(request.operation === "get"));
                }
            } finally {
                instance.stop();
            }
        }
    });

    it("restricts sensitive storage before reading it and scrubs previously saved searches", async () => {
        const previous = {
            [stateKey]: local[stateKey],
            routerstate_: {
                kind: "routerstate",
                id: "",
                path: "items/test-item",
                params: { vault: "test-vault", search: "private query", tag: "personal", host: "true" },
            },
        };
        const instance = startWorker(previous, {}, clock);
        try {
            assert.equal(await instance.message({ type: "requestMasterKey" }), null);
            for (const area of [instance.browser.storage.local, instance.browser.storage.session]) {
                assert.equal(area.access.trustedOnly, !isSafari);
                if (!isSafari) assert.equal(area.access.readBeforeRestriction, false);
            }
            assert.deepEqual(previous.routerstate_, { path: "items/test-item", params: { vault: "test-vault" } });
            assert.equal(previous[stateKey], local[stateKey]);
            assert.deepEqual(instance.errors, []);
        } finally {
            instance.stop();
        }
    });

    it("does not load account data when the local storage restriction fails", async () => {
        const instance = startWorker(local, {}, clock, true);
        try {
            await assert.rejects(instance.message({ type: "requestMasterKey" }), /Cannot restrict local storage/);
            assert.equal(instance.browser.storage.local.access.readBeforeRestriction, false);
            assert.equal(instance.menus.size, 0);
        } finally {
            instance.stop();
        }
    });

    it("starts locked, then stores a genuine unlock only in session memory", async () => {
        const originalSnapshot = JSON.stringify(local);
        assert.equal(await requestKey(), null);
        assert.equal(JSON.stringify(local), originalSnapshot, "background reads must not overwrite popup storage");
        assert.equal(worker.menus.get("openPopup").enabled, !isSafari);
        assert.deepEqual(worker.errors, []);
        assert.ok((await unlock()).id);
        assert.equal(session[unlockStateKey].masterKey, masterKey);
        for (const secret of [masterKey, "test-only-secret", "a test-only master password"]) {
            assert.equal(JSON.stringify(local).includes(secret), false);
        }
        assert.equal(worker.badge, "1");
        assert.equal([...worker.menus.values()].find((m) => !m.parentId).title, "Example Login");
    });

    it("restores after termination without renewing the deadline, recreating lost alarms", async () => {
        const beforeRestart = [...worker.menus.keys()];
        const original = { ...session[unlockStateKey] };
        worker.stop();
        clock.now += 30000;
        worker = startWorker(local, session, clock);
        assert.equal(await flush(), false);
        assert.equal(session[unlockStateKey].unlockId, original.unlockId);
        assert.equal(session[unlockStateKey].expiresAt, original.expiresAt);
        assert.equal(worker.alarms.get(autoLockAlarm)!.when, original.expiresAt);
        const response = await requestKey();
        assert.equal(response.masterKey, masterKey);
        assert.equal(response.id, original.unlockId);
        assert.deepEqual([...worker.menus.keys()], beforeRestart);
    });

    it("sends a secret only to the original top document after restoring the vault", async () => {
        const tab = await worker.browser.tabs.get();
        const menuItemId = [...worker.menus.values()].find((m) => m.title === "Password").id;
        const click = (frameId = 0) =>
            worker.browser.contextMenus.onClicked.emit({ menuItemId, frameId, pageUrl: tab.url }, tab);
        click(2);
        const getWindow = worker.browser.windows.get;
        worker.browser.windows.get = async () => ({ focused: false });
        click();
        await flush();
        assert.equal(worker.fills.length, 0, "a context menu cannot vouch for window focus");
        worker.browser.windows.get = getWindow;
        const get = worker.browser.tabs.get;
        worker.browser.tabs.get = async () => ({ ...tab, active: false });
        click();
        await flush();
        assert.equal(worker.fills.length, 0);
        worker.browser.tabs.get = get;
        click();
        await flush();
        assert.deepEqual(JSON.parse(JSON.stringify(worker.fills)), [{ password: "test-only-secret" }]);
        await unlock();
        click();
        await flush();
        assert.equal(worker.fills.length, 1, "stale menu");
    });

    it("restores sidebar state without turning passive tab or focus updates into vault activity", async () => {
        const { runtime } = worker.browser;
        const sender = { id: runtime.id, url: runtime.getURL("sidebar.html#/items") };
        const before = { ...session[unlockStateKey] };
        clock.now += 1000;
        try {
            const state = await worker.message({ type: "requestMasterKey" }, sender);
            if (isSafari) return assert.equal(state, undefined);
            assert.equal(state.id, before.unlockId);
            assert.equal(await worker.message({ type: "validateUnlock", unlockId: state.id }, sender), true);
            assert.equal(await worker.message({ type: "validateUnlock", unlockId: "expired" }, sender), false);
            assert.deepEqual(session[unlockStateKey], before);
            for (const bad of [
                { ...sender, tab: { id: 1 } },
                { ...sender, url: runtime.getURL("inline.html") },
                { ...sender, url: runtime.getURL("sidebar.html?extra") },
                { ...sender, id: "foreign" },
            ]) {
                assert.equal(await worker.message({ type: "requestMasterKey" }, bad), undefined);
            }
        } finally {
            clock.now -= 1000;
        }
    });

    it("limits sidebar and toolbar HTTP fills to the experimental Harbor page", async function () {
        if (isSafari) return this.skip();
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const original = tab.url;
        const url = "http://localhost:3219/";
        const before = worker.fills.length;
        try {
            for (const sidebar of [true, false]) {
                const open = async (page: string, focused?: string, action = "login") => {
                    tab.url = page;
                    worker.setAction(action);
                    worker.setFocused(focused);
                    const onMessage = event(),
                        onDisconnect = event(),
                        messages: any[] = [];
                    runtime.onConnect.emit({
                        name: sidebar ? "padloc-sidebar-picker" : "padloc-login-picker",
                        sender: { id: runtime.id, url: runtime.getURL(sidebar ? "sidebar.html" : "popup.html") },
                        onMessage,
                        onDisconnect,
                        postMessage: (message: unknown) => messages.push(message),
                        disconnect: () => onDisconnect.emit(),
                    });
                    onMessage.emit({
                        tabId: tab.id,
                        windowId: tab.windowId,
                        url: page,
                        unlockId: session[unlockStateKey].unlockId,
                        field: sidebar ? { token: "harbor-field", action, focused } : undefined,
                    });
                    await flush();
                    return { messages, onMessage, onDisconnect };
                };
                for (const other of [url + "other", url + "?query", "http://localhost:3220/", "http://example.com/"]) {
                    assert.deepEqual((await open(other)).messages, []);
                }
                if (!harbor) {
                    assert.deepEqual((await open(url)).messages, []);
                    continue;
                }
                for (const [focused, action, values] of [
                    [undefined, "login", { username: "alex@example.test", password: "harbor-password" }],
                    ["username", "username", { username: "alex@example.test" }],
                    ["password", "password", { password: "harbor-password" }],
                ] as const) {
                    const { messages, onMessage, onDisconnect } = await open(url, focused);
                    assert.doesNotMatch(JSON.stringify(messages), /harbor-password/);
                    assert.equal(worker.fills.length, before);
                    const choice = messages[0].bindings.find((ref: any) => ref.action === action);
                    assert.equal(choice.itemId, "harbor");
                    onMessage.emit(choice.id);
                    await flush();
                    assert.deepEqual({ ...worker.fills.pop() }, values);
                    onDisconnect.emit();
                }
                const code = await open(url, "totp", "totp");
                const { bindings } = code.messages[0];
                assert.equal(bindings.length, 1);
                assert.equal(bindings[0].action, "totp");
                assert.equal(bindings[0].index, 4);
                assert.doesNotMatch(JSON.stringify(code.messages), /harbor-password|GEZDG|JBSWY/);
                code.onMessage.emit(bindings[0].id);
                await flush();
                const values = worker.fills.pop();
                assert.deepEqual(Object.keys(values), ["totp"]);
                assert.match(values.totp, /^\d{6}$/);
                code.onDisconnect.emit();
            }
        } finally {
            tab.url = original;
            worker.setAction("login");
            worker.setFocused("username");
        }
    });

    it("requires a trusted selection for each embedded origin and rechecks visibility and document identity", async function () {
        if (browserTarget !== "chromium") return this.skip();
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const top = {
            frameId: 0,
            documentId: "root",
            frameType: "outermost_frame",
            documentLifecycle: "active",
            parentFrameId: -1,
            url: tab.url,
        };
        const frame = {
            frameId: 4,
            documentId: "child",
            parentDocumentId: "root",
            url: "https://identity.example.com/login",
            origin: "https://identity.example.com",
        };
        const child = { ...frame, documentLifecycle: "active", parentFrameId: 0, frameType: "sub_frame" };
        const navigation = { getAllFrames: async () => [top, child] };
        Object.assign(worker.browser, { webNavigation: navigation });
        const original = tabs.sendMessage;
        let visible = true;
        const before = worker.fills.length;
        tabs.sendMessage = async (id, msg, opts) => {
            if (msg.type === "watchFrame") return opts.documentId === top.documentId;
            if (msg.type === "locateFrame") return opts.documentId === frame.documentId ? [[50, 50]] : false;
            if (msg.type === "verifyFrame") return visible && opts.documentId === top.documentId;
            if (opts.frameId === 0) return false;
            assert.equal(opts.documentId, frame.documentId);
            return original(id, { ...msg, testFrame: frame }, opts);
        };
        const open = async (sidebar: boolean) => {
            const onMessage = event(),
                onDisconnect = event(),
                messages: any[] = [];
            runtime.onConnect.emit({
                name: sidebar ? "padloc-sidebar-picker" : "padloc-login-picker",
                sender: { id: runtime.id, url: runtime.getURL(sidebar ? "sidebar.html" : "popup.html") },
                onMessage,
                onDisconnect,
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => onDisconnect.emit(),
            });
            onMessage.emit({
                tabId: tab.id,
                windowId: tab.windowId,
                url: tab.url,
                unlockId: session[unlockStateKey].unlockId,
                field: sidebar ? { token: "field", action: "login", frame } : undefined,
            });
            await flush();
            const choice = messages[0]?.bindings.find((item: any) => item.action === "login");
            return {
                choice,
                select: async (approval?: string) => {
                    onMessage.emit(approval ? { id: choice.id, approval } : choice.id);
                    await flush();
                    onDisconnect.emit();
                    return messages[1]?.result;
                },
            };
        };
        try {
            const unapproved = await open(true);
            assert.equal(unapproved.choice.confirmOrigin, frame.origin);
            assert.equal(await unapproved.select(), "changed");
            const changed = await open(false);
            child.documentId = "replacement";
            assert.equal(await changed.select("always"), "changed");
            child.documentId = frame.documentId;
            const hidden = await open(false);
            visible = false;
            assert.equal(await hidden.select("always"), "changed");
            visible = true;
            assert.equal(worker.fills.length, before);
            assert.equal(await (await open(true)).select("once"), "filled");
            assert.equal(worker.fills.pop().password, "test-only-secret");
            const remember = await open(false);
            assert.equal(remember.choice.confirmOrigin, frame.origin);
            assert.equal(await remember.select("always"), "filled");
            worker.fills.pop();
            const allowed = await open(true);
            assert.equal(allowed.choice.confirmOrigin, undefined);
            assert.equal(await allowed.select(), "filled");
            assert.equal(worker.fills.pop().password, "test-only-secret");
        } finally {
            tabs.sendMessage = original;
            Reflect.deleteProperty(worker.browser, "webNavigation");
            for (const key of Object.keys(local)) if (key.startsWith("frameApproval:")) delete local[key];
        }
    });

    async function openSidebarPicker(source: object, changes: object) {
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const onMessage = event(),
            onDisconnect = event(),
            messages: any[] = [];
        let closed = false;
        runtime.onConnect.emit({
            name: "padloc-sidebar-picker",
            sender: source,
            onMessage,
            onDisconnect,
            postMessage: (msg: unknown) => messages.push(msg),
            disconnect: () => {
                closed = true;
                onDisconnect.emit();
            },
        });
        onMessage.emit({
            tabId: tab.id,
            windowId: tab.windowId,
            url: tab.url,
            unlockId: session[unlockStateKey].unlockId,
            ...changes,
        });
        await flush();
        return { messages, closed, onMessage, onDisconnect };
    }

    it("requires a live document and an exact current URL after same-document navigation", async function () {
        if (browserTarget !== "chromium") return this.skip();
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const initial = tab.url;
        const send = tabs.sendMessage;
        const before = worker.fills.length;
        const frame = {
            documentId: "top-document",
            parentFrameId: -1,
            frameType: "outermost_frame",
            documentLifecycle: "active",
        };
        let current: object | null;
        const navigation = {
            async getFrame({ tabId, frameId }: { tabId: number; frameId: number }) {
                assert.equal(tabId, tab.id);
                assert.equal(frameId, 0);
                return current;
            },
        };
        Object.assign(worker.browser, { webNavigation: navigation });
        const attempt = async (source: object = {}, documentUrl = tab.url) => {
            const { messages, onMessage } = await openSidebarPicker(
                { id: runtime.id, url: runtime.getURL("sidebar.html") },
                { field: { token: "current-field", action: "login" } }
            );
            tabs.sendMessage = (id, msg, opts) =>
                send(id, { ...msg, testFrame: { url: initial, ...source }, testDocumentUrl: documentUrl }, opts);
            onMessage.emit(messages[0].bindings.find((item: any) => item.action === "login").id);
            await flush();
            return messages[1]?.result;
        };
        try {
            for (const suffix of ["#/signin", "/?next=home", "?flow=1#step"]) {
                tab.url = initial + suffix;
                current = { ...frame, url: tab.url };
                assert.equal(await attempt(), "filled", suffix);
                assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), {
                    username: "test-login",
                    password: "test-only-secret",
                });
            }
            const active = { ...frame, url: tab.url };
            const launcher = {
                id: runtime.id,
                frameId: 0,
                tab,
                url: initial,
                origin: new URL(initial).origin,
                documentId: frame.documentId,
                documentLifecycle: "active",
            };
            const label = () => worker.message({ type: "inlineLabel" }, launcher);
            assert.ok(await label());
            if (inlinePicker) assert.equal(typeof (await worker.message({ type: "beginInline" }, launcher)), "string");
            for (const invalid of [
                null,
                { ...active, url: initial },
                { ...active, documentId: "replacement" },
                { ...active, documentLifecycle: "cached" },
                { ...active, errorOccurred: true },
                { ...active, parentFrameId: 0, frameType: "sub_frame" },
            ]) {
                current = invalid;
                assert.equal(await label(), false);
                assert.equal(await attempt(), "changed");
            }
            current = active;
            for (const source of [
                { url: "https://other.example/login" },
                { url: "http://example.com/login" },
                { documentId: undefined },
                { documentLifecycle: "prerender" },
                { tab: { ...tab, url: initial } },
            ])
                assert.equal(await attempt(source), "changed");
            assert.equal(await attempt({}, initial), "changed");
            assert.equal(worker.fills.length, before);
        } finally {
            tab.url = initial;
            tabs.sendMessage = send;
            Reflect.deleteProperty(worker.browser, "webNavigation");
        }
    });

    it("binds sidebar suggestions to the active site and prepares one fill only on selection", async function () {
        if (isSafari) return this.skip();
        const { runtime, tabs } = worker.browser;
        const sender = { id: runtime.id, url: runtime.getURL("sidebar.html#/items") };
        const tab = await tabs.get();
        const field = { token: "local-reference", focused: "password", action: "login" };
        const start = (source: object = sender, changes: object = {}) =>
            openSidebarPicker(source, { field, ...changes });
        for (const source of [
            { ...sender, tab },
            { ...sender, id: "foreign" },
            { ...sender, url: runtime.getURL("inline.html") },
            { ...sender, url: runtime.getURL("popup.html") },
        ]) {
            assert.ok((await start(source)).closed);
        }
        for (const params of [
            { windowId: 500 },
            { url: "https://other.example/" },
            { unlockId: "stale" },
            { field: { ...field, focused: "totp" } },
            { field: { token: field.token, action: "invalid" } },
            { field: { token: field.token, action: "login", allowText: true } },
        ]) {
            assert.ok((await start(sender, params)).closed);
        }
        const original = tabs.sendMessage;
        let probes = 0;
        tabs.sendMessage = async (id, msg, options) => {
            probes++;
            assert.equal(msg.sidebarToken, field.token);
            return original(id, msg, options);
        };
        const before = worker.fills.length;
        try {
            for (const [action, expected] of [
                ["login", { username: "test-login", password: "test-only-secret" }],
                ["username", { username: "test-login" }],
                ["password", { password: "test-only-secret" }],
            ] as const) {
                const unfocused = await start(sender, { field: { token: field.token, action: "login" } });
                const offer = unfocused.messages[0];
                assert.equal(offer.focused, undefined);
                assert.equal(offer.bindings.length, 3);
                const selected = offer.bindings.find((binding: any) => binding.action === action);
                assert.ok(selected);
                assert.equal(worker.fills.length, before);
                const previous = probes;
                unfocused.onMessage.emit(selected.id);
                await flush();
                assert.equal(probes, previous + 1);
                assert.equal(unfocused.messages[1].result, "filled");
                assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), expected);
            }
            const single = await start(sender, { field: { token: field.token, action: "password" } });
            assert.equal(single.messages[0].bindings.length, 1);
            assert.equal(single.messages[0].bindings[0].action, "password");
            single.onDisconnect.emit();
            probes = 0;
            for (const step of ["disconnected", "inactive", "unknown", "wrong-step", "fill"]) {
                const view = await start();
                const data = view.messages[0];
                assert.equal(data.origin, "https://example.com");
                assert.equal(data.choices, undefined);
                assert.doesNotMatch(
                    JSON.stringify(data),
                    /test-login|Example Login|My Vault|test-only-secret|masterKey|unlockId|JBSWY/
                );
                assert.equal(data.focused, "password");
                assert.equal(data.bindings.length, 3);
                const password = data.bindings.find((binding: any) => binding.action === "password");
                assert.equal(password.index, 1);
                assert.equal(worker.fills.length, before);
                if (step === "inactive") tab.active = false;
                if (step === "disconnected") view.onDisconnect.emit();
                if (step === "wrong-step") worker.setAction("totp");
                view.onMessage.emit(step === "unknown" ? "other" : password.id);
                view.onMessage.emit(data.bindings.find((binding: any) => binding.action === "login").id);
                await flush();
                worker.setAction("login");
                tab.active = true;
                if (step !== "fill") {
                    assert.equal(worker.fills.length, before);
                    assert.equal(probes, step === "wrong-step" ? 1 : 0);
                } else {
                    assert.equal(probes, 2);
                    assert.equal(view.messages[1].result, "filled");
                    assert.equal(worker.fills.length, before + 1);
                    assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { password: "test-only-secret" });
                }
            }
        } finally {
            tabs.sendMessage = original;
            worker.setAction("login");
            tab.active = true;
        }
    });

    it("signs from the sidebar only for the original, still eligible conditional request", async function () {
        if (isSafari) return this.skip();
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const request = { operation: "get", challenge: "AQID", rpId: "example.com", allowCredentials: [] };
        const before = worker.fills.length;
        try {
            for (const live of [
                undefined,
                { ...request, challenge: "BAUG" },
                { ...request, allowCredentials: ["AQ"] },
                { ...request, userVerification: "discouraged" },
                request,
            ]) {
                worker.setRequest(live);
                const onMessage = event(),
                    onDisconnect = event(),
                    messages: any[] = [];
                runtime.onConnect.emit({
                    name: "padloc-sidebar-picker",
                    sender: { id: runtime.id, url: runtime.getURL("sidebar.html") },
                    onMessage,
                    onDisconnect,
                    postMessage: (data: unknown) => messages.push(data),
                    disconnect: () => onDisconnect.emit(),
                });
                onMessage.emit({
                    tabId: tab.id,
                    windowId: tab.windowId,
                    url: tab.url,
                    unlockId: session[unlockStateKey].unlockId,
                    field: { action: "login", token: "test", request },
                });
                await flush();
                const offer = messages[0];
                assert.ok(offer.bindings.some((binding: any) => binding.action === "login"));
                const key = offer.bindings.find((binding: any) => binding.action === "passkey");
                assert.equal(key.passkeyName, "Example key");
                assert.doesNotMatch(JSON.stringify(offer), /challenge|credentialId|privateKey|test-only-secret/);
                assert.equal(worker.fills.length, before);
                onMessage.emit(key.id);
                onMessage.emit(key.id);
                await flush();
                assert.equal(messages[1].result, live === request ? "filled" : "changed");
                if (live === request) {
                    const assertion = worker.fills.pop();
                    assert.ok(assertion.signature && !assertion.password);
                    assert.equal(
                        JSON.parse(Buffer.from(assertion.clientDataJSON, "base64url").toString()).challenge,
                        request.challenge
                    );
                }
                assert.equal(worker.fills.length, before);
                onDisconnect.emit();
            }
        } finally {
            worker.setRequest(undefined);
        }
    });

    it("verifies in the original popup or sidebar and cancels if it closes", async () => {
        const { runtime } = worker.browser;
        const before = worker.fills.length;
        const deadline = session[unlockStateKey].expiresAt;
        const tab = await worker.browser.tabs.get();
        const request = {
            operation: "get",
            challenge: "AQID",
            rpId: "example.com",
            allowCredentials: [],
            userVerification: "required",
        };
        worker.setRequest(request);
        try {
            for (const sidebar of isSafari ? [false] : [false, true])
                for (const cancel of [true, false]) {
                    const onMessage = event(),
                        onDisconnect = event(),
                        messages: any[] = [];
                    runtime.onConnect.emit({
                        name: sidebar ? "padloc-sidebar-picker" : "padloc-login-picker",
                        sender: { id: runtime.id, url: runtime.getURL(sidebar ? "sidebar.html" : "popup.html") },
                        onMessage,
                        onDisconnect,
                        postMessage: (message: any) => messages.push(message),
                        disconnect: () => {},
                    });
                    onMessage.emit({
                        unlockId: session[unlockStateKey].unlockId,
                        tabId: tab.id,
                        windowId: tab.windowId,
                        url: tab.url,
                        field: sidebar ? { action: "login", token: "test", request } : undefined,
                    });
                    await flush();
                    onMessage.emit(messages[0].bindings.find((b: any) => b.action === "passkey").id);
                    const waitFor = async (index: number) => {
                        for (let i = 0; i < 200 && !messages[index]; i++)
                            await new Promise((resolve) => setTimeout(resolve, 20));
                        return messages[index];
                    };
                    const { verification } = await waitFor(1);
                    assert.equal(verification.origin, "https://example.com");
                    assert.equal(verification.userName, "Example key");
                    assert.equal(verification.error, false);
                    assert.equal(worker.fills.length, before);
                    if (cancel) onDisconnect.emit();
                    else {
                        onMessage.emit({ verificationReply: { action: "password", password: "incorrect" } });
                        const retry = (await waitFor(2)).verification;
                        assert.equal(retry.error, true);
                        assert.notEqual(retry.challenge, verification.challenge);
                    }
                    onMessage.emit({
                        verificationReply: { action: "password", password: "a test-only master password" },
                    });
                    if (cancel) {
                        await flush();
                        assert.equal(worker.fills.length, before);
                        continue;
                    }
                    assert.equal((await waitFor(3)).result, "filled");
                    assert.equal(worker.fills.length, before + 1);
                    const assertion = worker.fills.pop();
                    assert.ok(assertion.signature);
                    assert.equal(Buffer.from(assertion.authenticatorData, "base64url")[32] & 4, 4);
                    assert.equal(session[unlockStateKey].expiresAt, deadline);
                }
        } finally {
            worker.setRequest(undefined);
        }
    });

    it("verifies the selected change and current account before enrollment", async () => {
        const { runtime } = worker.browser;
        const connect = (tab?: { id: number }) => {
            const onMessage = event(),
                onDisconnect = event(),
                messages: any[] = [];
            let closed = false;
            runtime.onConnect.emit({
                name: "padloc-manage-verification",
                sender: { id: runtime.id, url: runtime.getURL("popup.html"), tab },
                onMessage,
                onDisconnect,
                disconnect: () => {
                    closed = true;
                },
                postMessage: (message: any) => messages.push(message),
            });
            return {
                onMessage,
                onDisconnect,
                messages,
                get closed() {
                    return closed;
                },
            };
        };
        assert.ok(connect({ id: 1 }).closed);
        const wrong = connect();
        wrong.onMessage.emit({ accountId: "other-account", mode: "session" });
        await flush();
        assert.equal(wrong.messages.length, 0);
        const settings = connect();
        settings.onMessage.emit({ accountId: "test-account", mode: "biometric" });
        const waitFor = async (index: number) => {
            for (let i = 0; i < 200 && !settings.messages[index]; i++)
                await new Promise((resolve) => setTimeout(resolve, 20));
            return settings.messages[index].verification;
        };
        const first = await waitFor(0);
        assert.equal(first.origin, undefined);
        assert.equal(first.stage, "verify");
        assert.equal(first.change, "biometric");
        settings.onMessage.emit({ verificationReply: { action: "password", password: "incorrect" } });
        const retry = await waitFor(1);
        assert.equal(retry.error, true);
        assert.equal(retry.stage, "verify");
        settings.onMessage.emit({ verificationReply: { action: "password", password: "a test-only master password" } });
        const enroll = await waitFor(2);
        assert.equal(enroll.stage, "enroll");
        assert.notEqual(enroll.challenge, retry.challenge);
        settings.onDisconnect.emit();
    });

    it("requires authentication to opt into session verification and still needs an explicit picker choice", async () => {
        const { runtime } = worker.browser;
        const key = "pl_passkeyVerification_test-account";
        const previous = local[key];
        const before = worker.fills.length;
        const waitFor = async (condition: () => boolean) => {
            for (let i = 0; i < 200 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
            assert.ok(condition());
        };
        try {
            const change = event(),
                prompts: any[] = [];
            let closed = false;
            runtime.onConnect.emit({
                name: "padloc-manage-verification",
                sender: { id: runtime.id, url: runtime.getURL("popup.html") },
                onMessage: change,
                onDisconnect: event(),
                disconnect: () => {
                    closed = true;
                },
                postMessage: (msg: any) => prompts.push(msg.verification),
            });
            change.emit({ accountId: "test-account", mode: "session" });
            await waitFor(() => prompts.length === 1);
            assert.equal(prompts[0].change, "session");
            assert.equal(local[key], previous);
            change.emit({ verificationReply: { action: "password", password: "a test-only master password" } });
            await waitFor(() => closed);
            assert.ok(local[key]);
            assert.doesNotMatch(JSON.stringify(local[key]), /session|master password/);
            worker.setRequest({
                operation: "get",
                challenge: "AQID",
                rpId: "example.com",
                allowCredentials: [],
                userVerification: "required",
            });
            const onMessage = event(),
                messages: any[] = [];
            runtime.onConnect.emit({
                name: "padloc-login-picker",
                sender: { id: runtime.id, url: runtime.getURL("popup.html") },
                onMessage,
                onDisconnect: event(),
                postMessage: (msg: any) => messages.push(msg),
                disconnect: () => {},
            });
            onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: 1, url: "https://example.com/login" });
            await flush();
            assert.equal(worker.fills.length, before);
            onMessage.emit(messages[0].bindings.find((b: any) => b.action === "passkey").id);
            await waitFor(() => messages.length === 2);
            assert.equal(messages[1].result, "filled");
            assert.equal(worker.fills.length, before + 1);
            const assertion = worker.fills.pop();
            assert.equal(Buffer.from(assertion.authenticatorData, "base64url")[32] & 4, 4);
        } finally {
            worker.setRequest(undefined);
            if (previous === undefined) delete local[key];
            else local[key] = previous;
        }
    });

    it("only lets the toolbar choose a login once and keeps secrets out of suggestions", async () => {
        const onMessage = event(),
            onDisconnect = event(),
            messages: any[] = [];
        const port = {
            name: "padloc-login-picker",
            sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
            onMessage,
            onDisconnect,
            postMessage: (msg: unknown) => messages.push(msg),
            disconnect: () => onDisconnect.emit(),
        };
        worker.browser.runtime.onConnect.emit({ ...port, sender: { ...port.sender, tab: { id: 3 } } });
        assert.equal(onMessage.listeners.length, 0);
        worker.browser.runtime.onConnect.emit(port);
        onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: 1, url: "https://example.com/login" });
        await flush();
        assert.equal(messages[0].choices, undefined);
        assert.doesNotMatch(JSON.stringify(messages), /test-login|Example Login|My Vault|test-only-secret/);
        const login = messages[0].bindings.find((binding: any) => binding.action === "login");
        assert.equal(messages[0].focused, "username");
        const username = messages[0].bindings.find((binding: any) => binding.action === "username");
        assert.equal(username.itemId, "test-item");
        assert.equal(username.vaultId, "test-vault");
        assert.equal(username.index, 0);
        assert.notEqual(username.id, login.id);
        onMessage.emit(login.id);
        onMessage.emit(login.id);
        await flush();
        assert.equal(messages[1].result, "filled");
        assert.equal(worker.fills.length, 2);
        assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), {
            username: "test-login",
            password: "test-only-secret",
        });
    });

    function setPreference(key: string, newValue: unknown) {
        const oldValue = local[key];
        local[key] = newValue;
        worker.browser.storage.onChanged.emit({ [key]: { oldValue, newValue } }, "local");
    }

    function setAppAutofill(enabled: boolean) {
        setPreference("extensionAutofillFromApp", enabled);
    }

    it("revokes existing popup and sidebar fills and stops offering fields when disabled", async () => {
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const before = worker.fills.length;
        const request = { operation: "get", challenge: "AQID", rpId: "example.com", allowCredentials: [] };
        try {
            for (const sidebar of isSafari ? [false] : [false, true]) {
                const open = async (totp: boolean) => {
                    const action = totp ? "totp" : "login";
                    const field = totp ? { action, token: "test" } : { action, token: "test", request };
                    worker.setAction(action);
                    worker.setRequest(totp ? undefined : request);
                    const onMessage = event(),
                        onDisconnect = event(),
                        messages: any[] = [];
                    runtime.onConnect.emit({
                        name: sidebar ? "padloc-sidebar-picker" : "padloc-login-picker",
                        sender: { id: runtime.id, url: runtime.getURL(sidebar ? "sidebar.html" : "popup.html") },
                        onMessage,
                        onDisconnect,
                        postMessage: (msg: unknown) => messages.push(msg),
                        disconnect: () => onDisconnect.emit(),
                    });
                    onMessage.emit({
                        unlockId: session[unlockStateKey].unlockId,
                        tabId: tab.id,
                        windowId: tab.windowId,
                        url: tab.url,
                        field: sidebar ? field : undefined,
                    });
                    await flush();
                    return { messages, onMessage, onDisconnect };
                };
                for (const role of ["username", "password", "login", "totp"]) {
                    const old = await open(role === "totp");
                    const choice = old.messages[0].bindings.find((ref: any) => ref.action === role);
                    setAppAutofill(false);
                    old.onMessage.emit(choice.id);
                    await flush();
                    assert.equal(old.messages[1].result, "changed");
                    assert.equal(worker.fills.length, before);
                    old.onDisconnect.emit();
                    const disabled = await open(role === "totp");
                    assert.deepEqual(
                        Array.from(disabled.messages[0].bindings, (ref: any) => ref.action),
                        role === "totp" ? [] : ["passkey"]
                    );
                    disabled.onDisconnect.emit();
                    setAppAutofill(true);
                }
            }
        } finally {
            worker.setAction("login");
            worker.setRequest(undefined);
            setAppAutofill(true);
        }
    });

    it("previews only enabled popup roles without consuming a choice or prolonging unlock", async () => {
        const { runtime, tabs } = worker.browser;
        const tab = await tabs.get();
        const onMessage = event(),
            onDisconnect = event(),
            messages: any[] = [];
        const before = worker.fills.length;
        const lastActivity = session[unlockStateKey].lastActivity;
        runtime.onConnect.emit({
            name: "padloc-login-picker",
            sender: { id: runtime.id, url: runtime.getURL("popup.html") },
            onMessage,
            onDisconnect,
            postMessage: (msg: unknown) => messages.push(msg),
            disconnect: () => onDisconnect.emit(),
        });
        onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: tab.id, url: tab.url });
        await flush();
        const preview = (role: unknown) => onMessage.emit({ preview: role });
        setAppAutofill(false);
        preview("login");
        await flush();
        assert.equal(worker.previews.length, 0);
        setAppAutofill(true);
        try {
            for (const role of ["passkey", "totp", "constructor", messages[0].bindings[0].id]) {
                preview(role);
                await flush();
            }
            tab.active = false;
            preview("username");
            await flush();
            tab.active = true;
            assert.equal(worker.previews.length, 0);
            preview("username");
            preview(null);
            await flush();
            for (const role of ["login", "password", null]) {
                preview(role);
                await flush();
            }
            assert.deepEqual(JSON.parse(JSON.stringify(worker.previews)), [
                { preview: null },
                { preview: "login" },
                { preview: "password" },
                { preview: null },
            ]);
            assert.equal(session[unlockStateKey].lastActivity, lastActivity);
            assert.equal(worker.fills.length, before);
            assert.equal(messages.length, 1);
            onMessage.emit(messages[0].bindings[0].id);
            await flush();
            assert.equal(messages[1].result, "filled");
            assert.equal(worker.fills.length, before + 1);
            worker.fills.pop();
            preview("username");
            await flush();
            assert.equal(worker.previews.length, 4);
        } finally {
            tab.active = true;
            onDisconnect.emit();
            setAppAutofill(true);
        }
    });

    it("offers a password-only choice for a pair without exposing the plain-text identifier", async () => {
        const tab = await worker.browser.tabs.get();
        const previous = tab.url;
        tab.url = "https://example.org/login";
        try {
            const onMessage = event(),
                messages: any[] = [];
            worker.browser.runtime.onConnect.emit({
                name: "padloc-login-picker",
                sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
                onMessage,
                onDisconnect: event(),
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => {},
            });
            onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: tab.id, url: tab.url });
            await flush();
            assert.equal(messages[0].action, "login");
            assert.equal(messages[0].bindings.length, 1);
            assert.equal(messages[0].bindings[0].action, "password");
            assert.doesNotMatch(JSON.stringify(messages), /Legacy login|private text|legacy-secret/);
            const before = worker.fills.length;
            onMessage.emit(messages[0].bindings[0].id);
            await flush();
            assert.equal(messages[1].result, "filled");
            assert.equal(worker.fills.length, before + 1);
            assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { password: "legacy-secret" });
        } finally {
            tab.url = previous;
        }
    });

    it("offers a private manual text binding only on a safe focused username and never as a suggestion", async () => {
        const tab = await worker.browser.tabs.get();
        const previous = tab.url;
        tab.url = "https://example.org/login";
        try {
            for (const enabled of [false, true]) {
                worker.setManualText(enabled);
                const onMessage = event(),
                    messages: any[] = [];
                worker.browser.runtime.onConnect.emit({
                    name: "padloc-login-picker",
                    sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html#/items?host=true") },
                    onMessage,
                    onDisconnect: event(),
                    postMessage: (msg: unknown) => messages.push(msg),
                    disconnect: () => {},
                });
                onMessage.emit({
                    unlockId: session[unlockStateKey].unlockId,
                    tabId: tab.id,
                    windowId: tab.windowId,
                    url: tab.url,
                });
                await flush();
                const data = messages[0];
                assert.equal(data.bindings.length, enabled ? 2 : 1);
                assert.ok(data.bindings.some((binding: any) => binding.action === "password"));
                assert.doesNotMatch(JSON.stringify(data), /private text|legacy-secret/);
                const text = data.bindings.find((b: any) => b.action === "username");
                assert.equal(!!text, enabled);
                if (enabled) {
                    assert.equal(text.index, 0);
                    onMessage.emit(text.id);
                    await flush();
                    assert.equal(messages[1].result, "filled");
                    assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { username: "private text" });
                }
            }
        } finally {
            worker.setManualText(false);
            tab.url = previous;
        }
    });

    it("requires a fresh reply from the original picker when the toolbar popup owns focus", async () => {
        const { windows, tabs, runtime } = worker.browser;
        const saved = { ...windows };
        const tab = await tabs.get();
        const originalUrl = tab.url;
        windows.get = async () => ({ focused: false });
        try {
            for (const scenario of [
                "focused",
                "unfocused",
                "wrong-token",
                "disconnected",
                "navigated",
                "other-window",
                "suspended",
                "timeout",
            ]) {
                const onMessage = event(),
                    onDisconnect = event(),
                    messages: any[] = [];
                const before = worker.fills.length;
                tab.url = "https://example.org/login";
                windows.getLastFocused = async () => ({ id: scenario === "other-window" ? 9 : tab.windowId });
                runtime.onConnect.emit({
                    name: "padloc-login-picker",
                    sender: { id: runtime.id, url: runtime.getURL("popup.html") },
                    onMessage,
                    onDisconnect,
                    postMessage: (message: any) => {
                        messages.push(message);
                        if (!message.focusToken || scenario === "timeout") return;
                        if (scenario === "disconnected") onDisconnect.emit();
                        if (scenario === "navigated") tab.url += "?changed";
                        if (scenario === "suspended") clock.now += 2000;
                        onMessage.emit({
                            focusToken: scenario === "wrong-token" ? "stale" : message.focusToken,
                            focused: scenario !== "unfocused",
                        });
                    },
                    disconnect: () => onDisconnect.emit(),
                });
                onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: tab.id, url: tab.url });
                await flush();
                onMessage.emit(messages[0].bindings[0].id);
                await flush();
                const challenge = messages.find((m) => m.focusToken);
                const chromium = browserTarget === "chromium";
                assert.equal(!!challenge, chromium && scenario !== "other-window", scenario);
                if (challenge) assert.deepEqual(Object.keys(challenge), ["focusToken"]);
                assert.equal(onMessage.listeners.length, 0);
                assert.doesNotMatch(JSON.stringify(messages), /private text|legacy-secret/);
                if (scenario === "focused" && chromium) {
                    assert.equal(messages[messages.length - 1].result, "filled");
                    assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { password: "legacy-secret" });
                } else if (scenario !== "disconnected" || !chromium) {
                    assert.equal(messages[messages.length - 1].result, "changed", scenario);
                }
                assert.equal(worker.fills.length, before, scenario);
            }
        } finally {
            tab.url = originalUrl;
            Object.assign(windows, saved);
        }
    });

    it("releases only the requested step and never the TOTP seed", async () => {
        for (const role of ["username", "password", "totp"]) {
            worker.setAction(role);
            const onMessage = event(),
                messages: any[] = [];
            worker.browser.runtime.onConnect.emit({
                name: "padloc-login-picker",
                sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
                onMessage,
                onDisconnect: event(),
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => {},
            });
            onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: 1, url: "https://example.com/login" });
            await flush();
            assert.equal(messages[0].bindings[0].action, role);
            onMessage.emit(messages[0].bindings[0].id);
            await flush();
            assert.equal(messages[1].result, "filled");
            const values = worker.fills.pop();
            assert.deepEqual(Object.keys(values), [role]);
            if (role === "totp") assert.match(values.totp, /^\d{6}$/);
        }
        worker.setAction("login");
    });

    it("honors global icon preferences without exposing login details or extending the unlock", async () => {
        const sender = {
            id: "padloc-test",
            tab: { id: 1 },
            frameId: 0,
            origin: "https://example.com",
            url: "https://example.com/login",
        };
        const label = () => worker.message({ type: "inlineLabel" }, sender);
        const previous = session[unlockStateKey].lastActivity;
        assert.equal((await label())?.visibility, isSafari ? undefined : inlinePicker ? "always" : "focus");
        for (const [setting, visibility] of [
            [false, undefined],
            ["always", "always"],
            ["click", "always"],
            ["never", undefined],
        ] as const) {
            const count = worker.notifications.length;
            setPreference("extensionInline", setting);
            const labels = await label();
            assert.equal(labels?.visibility, isSafari ? undefined : visibility);
            if (inlinePicker && visibility) assert.equal(labels.expand, setting === "click" ? "click" : "focus");
            assert.ok(worker.notifications.slice(count).some((msg) => msg.type === "refreshLauncher"));
        }
        setPreference("extensionInline", true);
        await worker.message({ type: "state-changed" });
        const labels = await label();
        if (isSafari) assert.equal(labels, false);
        else {
            assert.deepEqual(
                Object.keys(labels).sort(),
                inlinePicker
                    ? ["expand", "open", "setup", "shortcuts", "visibility"]
                    : ["open", "setup", "shortcuts", "visibility"]
            );
            assert.equal(labels.shortcuts, true);
            assert.equal(labels.visibility, inlinePicker ? "always" : "focus");
            if (inlinePicker) assert.equal(labels.expand, "focus");
            assert.equal(labels.open, inlinePicker ? "Show autofill options" : "Open Padloc");
        }
        assert.equal(await worker.message({ type: "inlineLabel" }, { ...sender, frameId: 1 }), undefined);
        assert.equal(
            await worker.message({ type: "inlineLabel" }, { ...sender, origin: "https://other.example" }),
            false
        );
        assert.equal(session[unlockStateKey].lastActivity, previous);
    });

    it("restores the toolbar preference and updates it without touching the vault", async () => {
        if (isSafari) return;
        const before = JSON.stringify(local[stateKey]);
        const instance = startWorker({ ...local, openPadlocIn: "sidebar" }, {}, clock);
        try {
            await instance.message({ type: "requestMasterKey" });
            assert.deepEqual(instance.toolbar, [true]);
            if (browserTarget === "firefox") {
                let opened = false;
                instance.browser.sidebarAction.toggle = async () => {
                    opened = !opened;
                };
                instance.browser.action.onClicked.emit({});
                assert.ok(opened);
                instance.browser.action.onClicked.emit({});
                assert.equal(opened, false);
            }
            instance.browser.storage.onChanged.emit({ openPadlocIn: { newValue: "popup" } }, "local");
            instance.browser.storage.onChanged.emit({ openPadlocIn: { newValue: "sidebar" } }, "local");
            assert.deepEqual(instance.toolbar, [true, false, true]);
            assert.equal(JSON.stringify(local[stateKey]), before);
        } finally {
            instance.stop();
        }
    });

    it("hands a route to the opposite view once within the same window and unlock", async function () {
        if (isSafari) return this.skip();
        const { runtime, tabs } = worker.browser;
        const popup = { id: runtime.id, url: runtime.getURL("popup.html#/items") };
        const sidebar = { id: runtime.id, url: runtime.getURL("sidebar.html#/settings/extension") };
        const context = { windowId: 2, unlockId: session[unlockStateKey].unlockId };
        const route = { path: "items/harbor", params: { search: "harbor", host: "true" } };
        const save = { type: "rememberViewRoute", ...context, ...route };
        const take = { type: "takeViewRoute", ...context };
        const before = JSON.stringify(local);
        assert.equal(await worker.message(save, { ...popup, tab: { id: 1 } }), undefined);
        assert.equal(await worker.message(save, { ...popup, url: runtime.getURL("inline.html") }), undefined);
        assert.equal(await worker.message(save, { ...popup, url: runtime.getURL("popup.html?approval=1") }), undefined);
        assert.equal(await worker.message(take, sidebar), undefined);
        for (const [source, target] of [
            [popup, sidebar],
            [sidebar, popup],
        ]) {
            assert.equal(await worker.message(save, source), true);
            assert.equal(await worker.message(take, source), undefined);
            assert.equal(await worker.message({ ...take, windowId: 3 }, target), undefined);
            assert.equal(await worker.message({ ...take, unlockId: "stale" }, target), undefined);
            assert.deepEqual(JSON.parse(JSON.stringify(await worker.message(take, target))), route);
            assert.equal(await worker.message(take, target), undefined);
        }
        assert.equal(JSON.stringify(local), before);
        await worker.message(save, popup);
        tabs.onActivated.emit({ windowId: 2, tabId: 7 });
        assert.equal(await worker.message(take, sidebar), undefined);
        await worker.message(save, popup);
        clock.now += 5001;
        try {
            assert.equal(await worker.message(take, sidebar), undefined);
        } finally {
            clock.now -= 5001;
        }
    });

    it("only opens a Firefox popup for the initiating sidebar after it closes", async () => {
        if (browserTarget !== "firefox") return;
        const instance = startWorker({ ...local, openPadlocIn: "popup" }, {}, clock);
        try {
            const { runtime, sidebarAction, action, windows } = instance.browser;
            const sender = { id: runtime.id, url: runtime.getURL("sidebar.html#/items") };
            const message = { type: "switchToPopup", windowId: 42 };
            const opened: number[] = [];
            action.openPopup = async (options) => {
                opened.push(options!.windowId!);
            };
            assert.equal(await instance.message(message, { ...sender, tab: { id: 1 } }), undefined);
            sidebarAction.isOpen = async () => true;
            assert.equal(await instance.message(message, sender), false);
            sidebarAction.isOpen = async ({ windowId }) => windowId !== 42;
            assert.equal(await instance.message(message, sender), true);
            windows.get = async () => ({ focused: false });
            assert.equal(await instance.message(message, sender), false);
            assert.deepEqual(opened, [42]);
        } finally {
            instance.stop();
        }
    });

    it("opens the popup only after the initiating sidebar window has finished closing", async () => {
        if (browserTarget !== "chromium") return;
        const instance = startWorker({ ...local, openPadlocIn: "popup" }, {}, clock);
        const { runtime, sidePanel, action, windows } = instance.browser;
        const sender = { id: runtime.id, url: runtime.getURL("sidebar.html#/items") };
        const message = { type: "switchToPopup", windowId: 42 };
        const events: string[] = [];
        try {
            sidePanel.close = async ({ windowId }) => {
                events.push("close " + windowId);
            };
            action.openPopup = async (options) => {
                events.push("open " + options?.windowId);
            };
            assert.equal(await instance.message(message), undefined);
            assert.equal(await instance.message(message, { ...sender, tab: { id: 1 } }), undefined);
            assert.equal(await instance.message({ ...message, windowId: -1 }, sender), undefined);
            assert.deepEqual(events, []);
            await instance.message({ type: "requestMasterKey" });
            const switching = instance.message(message, sender);
            await new Promise((resolve) => setImmediate(resolve));
            sidePanel.onClosed.emit({ windowId: 43 });
            await new Promise((resolve) => setImmediate(resolve));
            assert.deepEqual(events, ["close 42"]);
            sidePanel.onClosed.emit({ windowId: 42 });
            assert.equal(await switching, true);
            assert.deepEqual(events, ["close 42", "open 42"]);
            assert.equal(sidePanel.onClosed.listeners.length, 0);

            sidePanel.close = async ({ windowId }) => {
                windows.get = async () => ({ focused: false });
                sidePanel.onClosed.emit({ windowId });
            };
            assert.equal(await instance.message(message, sender), false);
            assert.equal(sidePanel.onClosed.listeners.length, 0);
            assert.deepEqual(events, ["close 42", "open 42"]);
        } finally {
            instance.stop();
        }
    });

    it("opens only browser UI for a trusted field launcher and preserves Chrome activation", async () => {
        const { runtime, tabs, sidePanel, action } = worker.browser;
        const tab = await tabs.get();
        const top = {
            id: runtime.id,
            tab,
            frameId: 0,
            documentId: "top-document",
            documentLifecycle: "active",
            url: tab.url,
            origin: new URL(tab.url).origin,
        };
        const open = (source = top) => worker.message({ type: "openFromField" }, source);
        const label = () => worker.message({ type: "inlineLabel" }, top);
        const panels: number[] = [];
        let popups = 0;
        const original = action.openPopup,
            originalPanel = sidePanel.open;
        const fills = worker.fills.length;
        const before = session[unlockStateKey].lastActivity;
        sidePanel.open = async ({ windowId }) => {
            panels.push(windowId);
        };
        if (!isSafari)
            action.openPopup = async () => {
                popups++;
            };
        try {
            if (!inlinePicker) assert.equal(await worker.message({ type: "beginInline" }, top), undefined);
            const chrome = browserTarget === "chromium";
            const labels = await label();
            if (isSafari) assert.equal(labels, false);
            else
                assert.equal(
                    labels.open,
                    inlinePicker ? "Show autofill options" : chrome ? "Open in sidebar" : "Open Padloc"
                );
            for (const bad of [
                { ...top, frameId: 2 },
                { ...top, id: "other" },
                { ...top, documentLifecycle: "prerender" },
                { ...top, origin: "https://other.example" },
                { ...top, tab: { ...tab, active: false } },
                { ...top, url: top.url + "/different" },
            ]) {
                assert.ok(!(await open(bad)));
            }
            assert.equal(popups + panels.length, 0);
            const opened = open();
            assert.deepEqual(panels, chrome ? [tab.windowId] : [], "panel requested before the first await");
            assert.equal(await opened, chrome ? "sidebar" : !isSafari);
            assert.equal(popups, browserTarget === "firefox" ? 1 : 0);
            if (chrome) {
                sidePanel.open = async () => {
                    throw new Error("disabled");
                };
                await label();
                assert.equal(await open(), true);
                assert.equal(popups, 1);
                assert.equal(panels.length, 1);
                sidePanel.open = async ({ windowId }) => {
                    panels.push(windowId);
                };
                await label();
                setPreference("openPadlocIn", "popup");
                await worker.message({ type: "state-changed" });
                assert.equal((await label()).open, inlinePicker ? "Show autofill options" : "Open Padloc");
                assert.equal(await open(), true);
                assert.equal(popups, 2);
                assert.equal(panels.length, 1);
                if (inlinePicker) {
                    const browse = (source = top) =>
                        worker.message({ type: "openFromField", destination: "browseItems" }, source);
                    assert.equal(typeof (await worker.message({ type: "beginInline" }, top)), "string");
                    assert.equal(await browse({ ...top, documentId: "old" }), false);
                    assert.equal(await browse(), true);
                    assert.equal(panels.length, 1);
                    assert.equal(await browse(), false, "expired grants never open a popup");
                    assert.equal(popups, 3);
                    const take = {
                        type: "popupDestination",
                        tabId: tab.id,
                        unlockId: session[unlockStateKey].unlockId,
                    };
                    assert.equal(await worker.message(take, top), undefined);
                    assert.equal(
                        await worker.message(take, { id: runtime.id, url: runtime.getURL("sidebar.html") }),
                        undefined
                    );
                    assert.equal(await worker.message(take), "browseItems");
                    assert.equal(await worker.message(take), undefined);
                }
                setPreference("extensionInline", "never");
                await worker.message({ type: "state-changed" });
                assert.equal(await open(), false);
                assert.equal(popups, inlinePicker ? 3 : 2);
            }
            assert.equal(worker.fills.length, fills);
            assert.equal(session[unlockStateKey].lastActivity, before);
        } finally {
            action.openPopup = original;
            sidePanel.open = originalPanel;
            setPreference("extensionInline", "focus");
            setPreference("openPadlocIn", "sidebar");
            await worker.message({ type: "state-changed" });
        }
    });
    it("authenticates inline sessions and only delivers the chosen login or field", async function () {
        if (!inlinePicker) return;
        const tab = await worker.browser.tabs.get();
        const runtime = worker.browser.runtime;
        const top = {
            id: runtime.id,
            documentId: "top-document",
            documentLifecycle: "active",
            frameId: 0,
            tab,
            url: tab.url,
            origin: new URL(tab.url).origin,
        };
        const frame = {
            ...top,
            frameId: 7,
            documentId: "frame",
            origin: runtime.getURL("").slice(0, -1),
            url: runtime.getURL("inline.html"),
        };
        const grant = (source = top) => worker.message({ type: "beginInline" }, source);
        const connect = async (token: string, sender = frame) => {
            const onMessage = event(),
                onDisconnect = event(),
                messages: any[] = [];
            let closed = false;
            runtime.onConnect.emit({
                name: "padloc-inline-picker",
                sender,
                onMessage,
                onDisconnect,
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => {
                    closed = true;
                    onDisconnect.emit();
                },
            });
            onMessage.emit({ token });
            await flush();
            return {
                onMessage,
                messages,
                onDisconnect,
                get closed() {
                    return closed;
                },
            };
        };
        assert.equal(await grant({ ...top, frameId: 2 }), undefined);
        const once = await grant();
        assert.equal(typeof once, "string");
        assert.ok((await connect("unguessed")).closed);
        assert.ok((await connect(once, { ...frame, url: runtime.getURL("inline.html#other") })).closed);
        assert.ok((await connect(once, { ...frame, origin: top.origin })).closed);
        assert.ok((await connect(once, { ...frame, frameId: 0 })).closed);
        assert.ok((await connect(once, { ...frame, tab: { ...tab, id: 22 } })).closed);
        const opened = await connect(once);
        worker.browser.tabs.onActivated.emit({ windowId: tab.windowId + 1, tabId: 99 });
        await flush();
        assert.ok(!opened.closed, "another window must not cancel the picker");
        assert.equal(opened.messages[0].rows.length, 1);
        assert.equal(opened.messages[0].rows[0].name, "Example Login");
        assert.equal(opened.messages[0].rows[0].icon, "web");
        assert.equal(opened.messages[0].rows[0].favicon, "https://icons.duckduckgo.com/ip3/example.com.ico");
        assert.doesNotMatch(
            JSON.stringify(opened.messages),
            /test-login|test-only-secret|JBSWY|unlockId|masterKey|test-vault|test-item/
        );
        assert.ok((await connect(once)).closed, "cannot replay grant");
        worker.browser.tabs.onActivated.emit({ windowId: tab.windowId, tabId: 99 });
        assert.ok(opened.closed, "a tab switch in the same window cancels the picker");
        assert.ok((await connect(await grant({ ...top, documentId: "previous" }))).closed);
        const expired = await grant();
        clock.now += 5001;
        assert.ok((await connect(expired)).closed);
        clock.now -= 5001;
        const before = worker.fills.length;
        const activity = session[unlockStateKey].lastActivity;
        try {
            for (const result of ["partial", "changed"]) {
                worker.setFillResult(result);
                const view = await connect(await grant());
                const choice = view.messages[0].rows[0].login;
                view.onMessage.emit(choice);
                await flush();
                const warning = view.messages[1].warning;
                assert.equal(warning.title, result === "partial" ? "Auto-Fill Incomplete" : "Couldn’t Auto-Fill");
                assert.doesNotMatch(JSON.stringify(warning), /test-login|test-only-secret|Example Login/);
                view.onMessage.emit(choice);
                await flush();
                assert.equal(worker.fills.length, before + 1);
                worker.fills.pop();
            }
        } finally {
            worker.setFillResult("filled");
        }
        for (const action of ["username", "password", "login", "inactive", "unknown", "disconnect"]) {
            worker.setFocused(action === "password" ? "password" : "username");
            const view = await connect(await grant());
            const row = view.messages[0].rows[0];
            assert.ok(row.field && row.login && row.field !== row.login);
            assert.equal(row.fieldLabel, action === "password" ? "Fill Password" : "Fill Username");
            assert.equal(row.fieldIcon, action === "password" ? "lock" : "user");
            assert.equal(worker.fills.length, before);
            assert.equal(session[unlockStateKey].lastActivity, activity);
            if (action === "inactive") tab.active = false;
            if (action === "disconnect") view.onDisconnect.emit();
            view.onMessage.emit(action === "unknown" ? "other" : action === "login" ? row.login : row.field);
            view.onMessage.emit(row.login);
            await flush();
            tab.active = true;
            if (["username", "password", "login"].includes(action)) {
                assert.equal(worker.fills.length, before + 1);
                assert.deepEqual(
                    Object.keys(worker.fills.pop()),
                    action === "login" ? ["username", "password"] : [action]
                );
            }
            assert.equal(worker.fills.length, before);
        }
        const request = { operation: "get", challenge: "AQID", rpId: "example.com", allowCredentials: [] };
        try {
            for (const [focus, get] of [
                ["password", request],
                ["username", { ...request, rpId: "example.org" }],
                ["username", { ...request, allowCredentials: ["AQ"] }],
            ] as const) {
                worker.setFocused(focus);
                worker.setRequest(get);
                const view = await connect(await grant());
                assert.ok(view.messages[0].rows.every((r: any) => !r.passkey));
                view.onDisconnect.emit();
            }
            worker.setRequest(request);
            for (const cancel of [true, false]) {
                const view = await connect(await grant());
                const [key, password] = view.messages[0].rows;
                assert.equal(key.account, "Example key");
                assert.equal(key.name, password.name);
                assert.ok(key.itemToken && key.itemToken !== key.passkey);
                assert.equal(
                    await worker.message(
                        {
                            type: "resolveInlineItem",
                            tabId: tab.id,
                            unlockId: session[unlockStateKey].unlockId,
                            token: key.itemToken,
                        },
                        { id: runtime.id, url: runtime.getURL("sidebar.html") }
                    ),
                    "test-item"
                );
                assert.ok(key.passkey && !key.field && password.login);
                assert.doesNotMatch(
                    JSON.stringify(view.messages),
                    /test-item|test-vault|credentialId|privateKey|challenge|test-only-secret/
                );
                if (cancel) view.onDisconnect.emit();
                view.onMessage.emit(key.passkey);
                view.onMessage.emit(password.login);
                await flush();
                if (!cancel) {
                    const assertion = worker.fills.pop();
                    assert.ok(assertion?.signature && !assertion.password);
                    assert.equal(
                        JSON.parse(Buffer.from(assertion.clientDataJSON, "base64url").toString()).challenge,
                        request.challenge
                    );
                }
                assert.equal(worker.fills.length, before);
            }
        } finally {
            worker.setRequest(undefined);
        }
        const original = tab.url;
        try {
            worker.setAction("email");
            worker.setFocused("username");
            tab.url = top.url = "http://localhost:3220/";
            top.origin = "http://localhost:3220";
            assert.equal(await grant(), false);
            tab.url = top.url = "http://localhost:3219/";
            top.origin = "http://localhost:3219";
            if (!harbor) {
                assert.equal(await grant(), false);
            } else {
                assert.equal((await worker.message({ type: "inlineLabel" }, top)).shortcuts, false);
                assert.ok((await connect(await grant())).closed);
                worker.setAction("login");
                worker.setRequest({ ...request, rpId: "localhost" });
                const demo = await connect(await grant());
                const [passkey, login] = demo.messages[0].rows;
                assert.equal(passkey.name, "Harbor Demo");
                assert.ok(passkey.passkey && !passkey.login);
                assert.equal(login.name, passkey.name);
                assert.equal(passkey.methodLabel, "Passkey");
                assert.equal(login.methodLabel, "Password");
                assert.equal(demo.messages[0].openLabel, "View Item");
                assert.ok(login.login && login.field);
                assert.doesNotMatch(JSON.stringify(demo.messages), /harbor-password/);
                demo.onMessage.emit(login.login);
                await flush();
                assert.deepEqual(
                    { ...worker.fills.pop() },
                    { username: "alex@example.test", password: "harbor-password" }
                );
                worker.setRequest(undefined);
                worker.setFocused("password");
                const single = await connect(await grant());
                assert.equal(single.messages[0].rows.length, 1);
                single.onMessage.emit(single.messages[0].rows[0].field);
                await flush();
                assert.deepEqual({ ...worker.fills.pop() }, { password: "harbor-password" });
                worker.setAction("totp");
                worker.setFocused("totp");
                const demoCode = await connect(await grant());
                const { rows } = demoCode.messages[0];
                assert.equal(rows.length, 1);
                assert.equal(rows[0].fieldLabel, "Fill Demo code");
                assert.equal(rows[0].login, undefined);
                assert.doesNotMatch(JSON.stringify(demoCode.messages), /harbor-password|GEZDG|JBSWY/);
                demoCode.onMessage.emit(rows[0].field);
                await flush();
                const values = worker.fills.pop();
                assert.deepEqual(Object.keys(values), ["totp"]);
                assert.match(values.totp, /^\d{6}$/);
                assert.equal(worker.fills.length, before);
            }
            tab.url = top.url = "http://localhost:3219/other";
            assert.equal(await grant(), false);
            tab.url = top.url = original;
            top.origin = new URL(original).origin;
            worker.setAction("totp");
            worker.setFocused("totp");
            const code = await connect(await grant());
            assert.equal(code.messages[0].rows[0].fieldLabel, "Fill Code");
            assert.equal(code.messages[0].rows[0].fieldIcon, "totp");
            assert.doesNotMatch(JSON.stringify(code.messages), /JBSWY/);
            code.onDisconnect.emit();
            worker.setAction("login");
            tab.url = top.url = "https://example.org/login";
            top.origin = "https://example.org";
            worker.setFocused("username");
            worker.setManualText(true);
            const incompatible = await connect(await grant());
            assert.equal(incompatible.messages[0].emptyLabel, "No matching items found");
            incompatible.onDisconnect.emit();
            worker.setFocused("password");
            const password = await connect(await grant());
            assert.equal(password.messages[0].openPadlocLabel, "Open In Padloc");
            assert.equal(password.messages[0].rows[0].name, "Legacy login");
            assert.equal(password.messages[0].rows[0].login, undefined);
            password.onDisconnect.emit();
            tab.url = top.url = "https://multiple.example/login";
            top.origin = "https://multiple.example";
            const multiple = await connect(await grant());
            assert.equal(multiple.messages[0].rows.length, 2);
            multiple.onDisconnect.emit();
            worker.setFocused("username");
            const accounts = await connect(await grant());
            const email = accounts.messages[0].rows.find((row: any) => row.name === "Email login");
            const sidebar = { id: runtime.id, url: runtime.getURL("sidebar.html") };
            const detail = {
                type: "resolveInlineItem",
                tabId: tab.id,
                unlockId: session[unlockStateKey].unlockId,
                token: email.itemToken,
            };
            assert.equal(email.itemToken.length, 36);
            assert.notEqual(email.itemToken, email.field);
            assert.equal(await worker.message(detail, top), undefined);
            assert.equal(await worker.message(detail, frame), undefined);
            assert.equal(await worker.message({ ...detail, token: email.field }, sidebar), null);
            assert.equal(await worker.message({ ...detail, unlockId: "expired" }, sidebar), null);
            assert.equal(email.fieldLabel, "Fill Email");
            assert.equal(email.fieldIcon, "email");
            assert.doesNotMatch(JSON.stringify(accounts.messages), /demo@example|test-login/);
            accounts.onDisconnect.emit();
            assert.equal(await worker.message(detail, sidebar), "email-login");
            assert.equal(await worker.message(detail, sidebar), null);
            assert.equal(worker.fills.length, before);
            const preference = (newValue: string) =>
                worker.browser.storage.onChanged.emit({ openPadlocIn: { newValue } }, "local");
            preference("popup");
            try {
                const details = await connect(await grant());
                const row = details.messages[0].rows.find((entry: any) => entry.name === "Email login");
                details.onDisconnect.emit();
                assert.equal(
                    await worker.message({ type: "openFromField", destination: { itemToken: row.itemToken } }, top),
                    true
                );
                const take = { type: "popupDestination", tabId: tab.id, unlockId: session[unlockStateKey].unlockId };
                assert.equal(
                    await worker.message(take, { id: runtime.id, url: runtime.getURL("popup.html"), tab }),
                    undefined
                );
                assert.equal((await worker.message(take))?.itemId, "email-login");
                assert.equal(await worker.message(take), undefined);
                assert.equal(worker.fills.length, before);
            } finally {
                preference("sidebar");
            }
            const staleView = await connect(await grant());
            const staleToken = staleView.messages[0].rows[0].itemToken;
            staleView.onDisconnect.emit();
            tab.url = top.url = "https://unknown.example/login";
            assert.equal(await worker.message({ ...detail, token: staleToken }, sidebar), null);
            top.origin = "https://unknown.example";
            const empty = await connect(await grant());
            const { expires, ...view } = empty.messages[0];
            assert.ok(expires > clock.now);
            assert.deepEqual(view, {
                origin: top.origin,
                closeLabel: "Close",
                openLabel: "Open in sidebar",
                emptyLabel: "No matching items found",
                createLabel: "Create Item",
                browseLabel: "Browse Items",
            });
            empty.onMessage.emit(email.field);
            assert.ok(empty.closed);
            assert.equal(worker.fills.length, before);
        } finally {
            tab.url = original;
            worker.setFocused("username");
            worker.setManualText(false);
        }
    });

    it("binds inline shortcuts to the displayed item and waits for approval before releasing the action", async function () {
        if (!inlinePicker) return;
        const origin = "https://example.com";
        const personal = {
            name: "<Personal>",
            field: "field1",
            fieldLabel: "Fill Username",
            fieldIcon: "user",
            login: "login1",
        };
        const work = {
            name: "Work",
            icon: "login",
            field: "field2",
            fieldLabel: "Fill <Work email>",
            fieldIcon: "email",
        };
        const other = { ...personal, field: "field3", fieldLabel: "Fill Member ID", login: "login3" };
        const passkey = { name: "Harbor", icon: "web", account: "Alex", passkeyLabel: "Use Passkey", passkey: "pick" };
        const mixed = { ...passkey, methodLabel: "Passkey", favicon: "https://icons.example.test/login.ico" };
        const second = { ...passkey, account: "Sam", passkey: "second" };
        const password = { ...personal, name: "Harbor", methodLabel: "Password" };
        for (const key of ["none", "field", "login", "locked", "empty", "single", "passkey", "multiple", "keysOnly"]) {
            const rows = key === "none" ? [personal] : key === "single" ? [work] : [personal, work, other];
            const dom = new JSDOM(readFileSync(resolve(buildDirectory, "inline.html"), "utf8"), {
                url: "chrome-extension://padloc-test/inline.html",
                runScripts: "outside-only",
                pretendToBeVisual: true,
            });
            const win = dom.window;
            const doc = win.document;
            let now = 0;
            win.performance.now = () => now;
            const onMessage = event();
            const messages: unknown[] = [];
            const postMessage = (data: unknown) => messages.push(data);
            const runtime = {
                id: "padloc-test",
                connect: () => ({ onMessage, onDisconnect: event(), postMessage, disconnect() {} }),
            };
            const parent = {} as typeof win;
            dom.reconfigure({ windowTop: parent });
            Object.defineProperty(win, "parent", { value: parent });
            const animated = key === "login";
            const main = doc.querySelector("main")!;
            const fades: KeyframeAnimationOptions[] = [];
            main.animate = (_, options) => {
                fades.push(options as KeyframeAnimationOptions);
                return {} as Animation;
            };
            Object.assign(win, {
                CSS: { supports: () => true },
                SVGCircleElement: win.SVGElement,
                browser: { runtime },
                chrome: { runtime },
                matchMedia: (query: string) => ({ matches: !animated || !query.includes("reduced-motion") }),
            });
            const listen = win.addEventListener.bind(win);
            let start: (event: unknown) => void;
            win.addEventListener = (name: string, handler: any) =>
                name === "message" ? (start = handler) : listen(name, handler);
            try {
                runInContext(readFileSync(resolve(buildDirectory, "inline.js"), "utf8"), dom.getInternalVMContext());
                const channel = { postMessage, onmessage: undefined as any };
                start!({
                    isTrusted: true,
                    source: parent,
                    origin,
                    ports: [channel],
                    data: {
                        type: "padloc-inline",
                        token: "test",
                        fieldKey: key !== "none",
                        loginKey: key !== "none",
                        sidebarOpen: key === "field",
                    },
                });
                const common = { origin, expires: Date.now() + 30000, closeLabel: "Close" };
                onMessage.emit(
                    key === "locked"
                        ? {
                              ...common,
                              locked: true,
                              openLabel: "Unlock",
                          }
                        : key === "empty"
                        ? {
                              ...common,
                              openLabel: "Open in sidebar",
                              emptyLabel: "No matching items found",
                              createLabel: "Create Item",
                              browseLabel: "Browse Items",
                          }
                        : {
                              ...common,
                              rows:
                                  key === "passkey"
                                      ? [mixed, work, password]
                                      : key === "multiple"
                                      ? [mixed, { ...second, methodLabel: "Passkey" }, password]
                                      : key === "keysOnly"
                                      ? [passkey, second]
                                      : rows,
                              itemsLabel: "Items",
                              loginLabel: "Fill Login",
                              openPadlocLabel: "Open In Padloc",
                              openLabel: "View Item",
                          }
                );
                assert.equal(doc.querySelector('meta[name="color-scheme"]')?.getAttribute("content"), "light dark");
                assert.equal(main.hidden, true, "wait for the launcher to finish expanding");
                assert.equal(fades.length, 0);
                if (animated) now = 220;
                channel.onmessage({ data: "reveal" });
                assert.equal(main.hidden, false);
                assert.equal(fades.length, animated ? 1 : 0);
                if (animated) assert.equal(fades[0].delay || 0, 0);
                if (animated || key === "field") {
                    now = animated ? 340 : 260;
                    channel.onmessage({ data: { type: "shortcut", key } });
                    assert.equal(messages.pop(), "unavailable", "ignore shortcuts during the opening guard");
                }
                await new Promise<void>((resolve) => setImmediate(resolve));
                if (key === "locked") {
                    const blooms = doc.querySelector(
                        'main.locked pl-watercolor[start][compact][animate][aria-hidden="true"]'
                    );
                    assert.equal(blooms?.shadowRoot?.querySelectorAll(".bloom:not(.pigment)").length, 3);
                    assert.ok(
                        doc.querySelector("main.locked pl-logo#logo[draw]")?.shadowRoot?.querySelector("svg mask")
                    );
                    assert.ok(doc.querySelector("main.locked header > #close:only-child"));
                    assert.equal(doc.querySelector("#unlock.primary")!.textContent, "Unlock");
                    assert.equal(doc.querySelector("#unlock pl-icon")!.getAttribute("icon"), "unlock");
                    assert.equal(doc.querySelector("input, pl-select, section, kbd"), null);
                    now = 400;
                    channel.onmessage({ data: { type: "shortcut", key: "login" } });
                    assert.equal(messages.pop(), "unavailable");
                    assert.equal(messages.length, 2);
                    continue;
                }
                if (["single", "passkey", "multiple", "keysOnly"].includes(key)) {
                    assert.equal(doc.querySelector("#open"), null);
                } else {
                    assert.ok(doc.querySelector("header #open.transparent + #close"));
                    const empty = key === "empty";
                    const icon = doc.querySelector("#open > pl-icon")!;
                    assert.equal(icon.getAttribute("icon"), empty ? "sidebar" : "show");
                    assert.ok(icon.shadowRoot?.querySelector(empty ? "svg rect" : "svg circle"));
                    assert.equal(
                        doc.querySelector("#open")!.getAttribute("title"),
                        empty ? "Open in sidebar" : "View Item"
                    );
                    doc.querySelector<HTMLElement>("#open")!.click();
                }
                doc.querySelector<HTMLElement>("section pl-button")!.click();
                doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", altKey: true, cancelable: true }));
                assert.equal(messages.length, 2);
                assert.equal(messages[1], "ready");
                const actions = () =>
                    Array.from(doc.querySelectorAll("section pl-button"), (el) =>
                        el.shadowRoot!.querySelector("button")!.getAttribute("aria-label")
                    );
                if (["passkey", "multiple", "keysOnly"].includes(key)) {
                    const control = doc.querySelector("header pl-select")!;
                    const select = control.shadowRoot!.querySelector("select")!;
                    const labels =
                        key === "passkey"
                            ? ["Harbor · Passkey", "Work", "Harbor · Password"]
                            : key === "multiple"
                            ? ["Harbor · Passkey (Alex)", "Harbor · Passkey (Sam)", "Harbor · Password"]
                            : ["Harbor (Alex)", "Harbor (Sam)"];
                    assert.deepEqual(
                        Array.from(select.options, (option) => option.textContent?.trim()),
                        labels
                    );
                    assert.ok(select.classList.contains("overlay"));
                    assert.equal(control.shadowRoot!.querySelector(".fallback bdi")!.textContent, labels[0]);
                    assert.equal(
                        control.shadowRoot!.querySelector("slot")!.assignedElements()[0],
                        control.querySelector("#item-icon")
                    );
                    if (key !== "passkey") continue;
                    assert.deepEqual(actions(), ["Use Passkey · Alex", "Open In Padloc"]);
                    const badge = doc.querySelector("#item-icon")!.shadowRoot!;
                    const image = badge.querySelector("img")!;
                    assert.equal(image.getAttribute("referrerpolicy"), "no-referrer");
                    assert.ok(image.hidden);
                    image.dispatchEvent(new win.Event("load"));
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    assert.equal(image.hidden, false);
                    image.dispatchEvent(new win.Event("error"));
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    assert.ok(image.hidden);
                    assert.ok(badge.querySelector('pl-icon[icon="web"]'));
                    assert.equal(doc.querySelector("kbd"), null);
                    now = 400;
                    for (const key of ["field", "login"]) {
                        channel.onmessage({ data: { type: "shortcut", key } });
                        assert.equal(messages.pop(), "unavailable");
                    }
                    select.selectedIndex = 1;
                    select.dispatchEvent(new win.Event("change"));
                    await new Promise<void>((resolve) => setImmediate(resolve));
                    assert.ok(
                        doc.querySelector("pl-select > #item-icon")?.shadowRoot?.querySelector('pl-icon[icon="login"]')
                    );
                    assert.equal(control.shadowRoot!.querySelector(".fallback bdi")!.textContent, "Work");
                    assert.deepEqual(actions(), ["Fill <Work email> · Work", "Open In Padloc"]);
                    continue;
                }
                if (key === "single") {
                    assert.deepEqual(actions(), ["Fill <Work email> · Work", "Open In Padloc"]);
                    assert.ok(doc.querySelector("section pl-button:first-child.primary"));
                    const launch = doc.querySelector("section #open-padloc:last-child")!;
                    assert.ok(!launch.matches(".primary, .transparent"));
                    assert.equal(launch.querySelector("bdi")!.textContent, "Open In Padloc");
                    assert.ok(launch.querySelector('bdi + pl-icon[icon="arrow-right"]'));
                    assert.equal(launch.querySelector("kbd"), null);
                    assert.equal(launch.hasAttribute("aria-keyshortcuts"), false);
                    continue;
                }
                if (key === "empty") {
                    assert.equal(doc.querySelector("header bdi")!.textContent, "No matching items found");
                    assert.deepEqual(actions(), ["Create Item", "Browse Items"]);
                    assert.equal(doc.querySelector("input, pl-select, kbd"), null);
                    now = 400;
                    channel.onmessage({ data: { type: "shortcut", key: "login" } });
                    assert.equal(messages.pop(), "unavailable");
                    assert.equal(messages.length, 2);
                    continue;
                }
                assert.deepEqual(actions(), ["Fill Login · <Personal>", "Fill Username · <Personal>"]);
                assert.equal(doc.querySelectorAll("section pl-button.transparent").length, 0);
                assert.deepEqual(
                    Array.from(doc.querySelectorAll("section pl-icon"), (icon) => icon.getAttribute("icon")),
                    ["login", "user"]
                );
                const select = doc.querySelector("header pl-select")?.shadowRoot?.querySelector("select");
                if (rows.length === 1) {
                    assert.equal(select, undefined);
                    assert.equal(doc.querySelector("header bdi")!.textContent, personal.name);
                    assert.equal(doc.querySelector("kbd"), null);
                } else {
                    assert.ok(select);
                    assert.equal(select.hasAttribute("data-rich"), false);
                    assert.equal(select.querySelector("selectedcontent"), null);
                    assert.ok(
                        doc.querySelector("header pl-select")!.shadowRoot!.querySelector("pl-icon.dropdown-icon")
                    );
                    assert.equal(select.selectedIndex, 0);
                    assert.equal(select.options.length, rows.length);
                    assert.deepEqual(
                        Array.from(doc.querySelectorAll("section pl-button"), (b) =>
                            b.getAttribute("aria-keyshortcuts")
                        ),
                        ["Alt+Shift+Enter", "Alt+Enter"]
                    );
                    now = 400;
                    for (const index of [1, 0, 2]) {
                        select.selectedIndex = index;
                        select.dispatchEvent(new win.Event("change"));
                        await new Promise<void>((resolve) => setImmediate(resolve));
                        const row = rows[index];
                        const fieldButton = doc.querySelector('section pl-button[aria-keyshortcuts="Alt+Enter"]')!;
                        assert.equal(fieldButton.querySelector("bdi")!.textContent, row.fieldLabel);
                        assert.equal(fieldButton.querySelector("pl-icon")!.getAttribute("icon"), row.fieldIcon);
                        assert.equal(fieldButton.classList.contains("primary"), !("login" in row));
                        assert.ok(doc.querySelector("section pl-button:first-child.primary"));
                        assert.equal(doc.querySelectorAll("section pl-button.primary").length, 1);
                        const showOpen = index === 1;
                        assert.equal(!!doc.querySelector("header #open + #close"), index !== 1);
                        assert.equal(!!doc.querySelector('header #open > pl-icon[icon="show"]'), index !== 1);
                        assert.equal(!!doc.querySelector("section #open-padloc"), showOpen);
                        assert.equal(doc.querySelector("section pl-button.transparent"), null);
                        if (showOpen) assert.equal(actions()[1], "Open In Padloc");
                        assert.equal(actions()[index === 1 ? 0 : 1], row.fieldLabel + " · " + row.name);
                        assert.equal(actions().length, 2);
                        assert.equal(doc.querySelectorAll("kbd").length, index === 1 ? 1 : 2);
                        if (index === 1) {
                            channel.onmessage({ data: { type: "shortcut", key: "login" } });
                            assert.equal(messages.pop(), "unavailable");
                        }
                    }
                    assert.equal(messages.length, 2);
                    doc.elementFromPoint = () => doc.querySelectorAll("section pl-button")[key === "login" ? 0 : 1];
                    channel.onmessage({ data: { type: "shortcut", key } });
                    assert.deepEqual(JSON.parse(JSON.stringify(messages[2])), {
                        type: "select",
                        x: 0,
                        y: 0,
                        key,
                    });
                    assert.equal(messages.length, 3);
                    channel.onmessage({ data: "approved" });
                    assert.equal(messages[3], key === "login" ? other.login : other.field);
                }
                doc.querySelector<HTMLElement>("#close")!.click();
                assert.equal(doc.querySelector("main")!.childElementCount, 0);
            } finally {
                win.close();
            }
        }
    });

    it("limits page shortcuts to one account, the exact focused role and an active top document", async function () {
        if (isSafari) return;
        const tab = await worker.browser.tabs.get();
        const original = tab.url;
        const sender = () => ({
            id: worker.browser.runtime.id,
            tab,
            frameId: 0,
            url: tab.url,
            origin: new URL(tab.url).origin,
            documentId: "top-document",
        });
        const press = (action: string, extra = {}) =>
            worker.message({ type: "fillShortcut", action, token: crypto.randomUUID() }, { ...sender(), ...extra });
        const before = worker.fills.length;
        try {
            assert.equal(await press("username"), "filled");
            assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { username: "test-login" });
            assert.equal(await press("password"), "changed");
            worker.setFocused("password");
            assert.equal(await press("password"), "filled");
            assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { password: "test-only-secret" });
            assert.equal(await press("login"), "filled");
            assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), {
                username: "test-login",
                password: "test-only-secret",
            });
            assert.equal(await press("totp"), undefined);
            assert.equal(await press("login", { frameId: 1 }), undefined);
            assert.equal(await press("login", { origin: "https://other.example" }), false);
            assert.equal(await press("login", { tab: { ...tab, active: false } }), false);
            const mode = local.extensionInline;
            try {
                setPreference("extensionInline", "never");
                await worker.message({ type: "state-changed" });
                assert.equal(await press("login"), false);
            } finally {
                setPreference("extensionInline", mode);
                await worker.message({ type: "state-changed" });
            }
            tab.url = "https://multiple.example/login";
            const label = () => worker.message({ type: "inlineLabel" }, sender());
            assert.equal((await label()).shortcuts, false);
            assert.equal(await press("login"), "changed");
            assert.equal(await press("password"), "changed");
            worker.setFocused("username");
            assert.equal(await press("username"), "changed");
            worker.setAction("email");
            assert.equal(await press("username"), "changed", "only one of two accounts has an email");
            worker.setAction("login");
            tab.url = "https://example.org/login";
            assert.equal((await label()).shortcuts, true);
            worker.setManualText(true);
            assert.equal(await press("username"), "choose");
            assert.equal(await press("login"), "choose");
            tab.url = "https://email.example/login";
            worker.setAction("email");
            assert.equal(await press("login"), "changed");
            assert.equal(await press("username"), "filled");
            assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { username: "demo@example.test" });
            assert.equal(worker.fills.length, before);
        } finally {
            worker.setFocused("username");
            worker.setAction("login");
            worker.setManualText(false);
            tab.url = original;
        }
    });

    it("offers only an unlock prompt while locked, independent of stored matches", async () => {
        if (!inlinePicker) return;
        const locked = startWorker(local, {}, clock);
        const { runtime, tabs } = locked.browser;
        try {
            const tab = await tabs.get();
            for (const url of ["https://multiple.example/login", "https://unknown.example/login"]) {
                tab.url = url;
                const origin = new URL(url).origin;
                const sender = {
                    id: runtime.id,
                    tab,
                    frameId: 0,
                    url,
                    origin,
                    documentId: "top-document",
                    documentLifecycle: "active",
                };
                const token = await locked.message({ type: "beginInline" }, sender);
                assert.equal(typeof token, "string");
                const onMessage = event(),
                    onDisconnect = event(),
                    messages: any[] = [];
                let closed = false;
                runtime.onConnect.emit({
                    name: "padloc-inline-picker",
                    sender: {
                        ...sender,
                        frameId: 1,
                        documentId: "frame",
                        url: runtime.getURL("inline.html"),
                        origin: runtime.getURL("").slice(0, -1),
                    },
                    onMessage,
                    onDisconnect,
                    postMessage: (msg: unknown) => messages.push(msg),
                    disconnect: () => {
                        closed = true;
                        onDisconnect.emit();
                    },
                });
                onMessage.emit({ token });
                await locked.message({ type: "requestMasterKey" });
                assert.equal(messages.length, 1);
                const { expires, ...view } = messages[0];
                assert.ok(expires > clock.now);
                assert.deepEqual(view, {
                    origin,
                    locked: true,
                    openLabel: "Unlock",
                    closeLabel: "Close",
                });
                onMessage.emit("login");
                assert.equal(closed, true);
                assert.equal(locked.fills.length, 0);
            }
        } finally {
            locked.stop();
        }
    });

    it("keeps shortcuts disabled for multiple saved logins while locked", async () => {
        if (isSafari) return;
        const locked = startWorker(local, {}, clock);
        try {
            const tab = await locked.browser.tabs.get();
            tab.url = "https://multiple.example/login";
            const sender = {
                id: locked.browser.runtime.id,
                tab,
                frameId: 0,
                url: tab.url,
                origin: new URL(tab.url).origin,
            };
            const labels = await locked.message({ type: "inlineLabel" }, sender);
            assert.equal(labels.shortcuts, false);
            assert.equal(
                await locked.message({ type: "fillShortcut", action: "login", token: crypto.randomUUID() }, sender),
                "changed"
            );
            assert.equal(locked.fills.length, 0);
        } finally {
            locked.stop();
        }
    });

    it("shows an empty picker without accepting a selection when no origin matches", async () => {
        const tab = await worker.browser.tabs.get();
        const previous = tab.url;
        tab.url = "https://www.example.com/login";
        try {
            const onMessage = event(),
                messages: any[] = [];
            worker.browser.runtime.onConnect.emit({
                name: "padloc-login-picker",
                sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
                onMessage,
                onDisconnect: event(),
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => {},
            });
            onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: tab.id, url: tab.url });
            await flush();
            assert.equal(messages[0].origin, "https://www.example.com");
            assert.equal(messages[0].bindings.length, 0);
            assert.equal(onMessage.listeners.length, 0);
        } finally {
            tab.url = previous;
        }
    });

    it("limits methodless email choices to addresses and keeps conditional passkeys available", async () => {
        const tab = await worker.browser.tabs.get();
        const previous = tab.url;
        worker.setAction("email");
        try {
            for (const host of ["example.com", "email.example"]) {
                tab.url = `https://${host}/login`;
                worker.setRequest({ operation: "get", challenge: "AQID", rpId: host, allowCredentials: [] });
                const onMessage = event(),
                    onDisconnect = event(),
                    messages: any[] = [];
                worker.browser.runtime.onConnect.emit({
                    name: "padloc-login-picker",
                    sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
                    onMessage,
                    onDisconnect,
                    postMessage: (msg: unknown) => messages.push(msg),
                    disconnect: () => onDisconnect.emit(),
                });
                const before = worker.fills.length;
                onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: tab.id, url: tab.url });
                await flush();
                assert.equal(worker.fills.length, before);
                assert.equal(messages[0].action, "email");
                assert.equal(messages[0].bindings.length, 1);
                const [choice] = messages[0].bindings;
                if (host === "example.com") {
                    // This login has a handle rather than an email address.
                    assert.equal(choice.action, "passkey");
                    onDisconnect.emit();
                    continue;
                }
                assert.doesNotMatch(JSON.stringify(messages), /demo@example|Email login/);
                assert.equal(choice.action, "username");
                assert.ok(!JSON.stringify(messages).includes("email-secret"));
                onMessage.emit(choice.id);
                await flush();
                assert.equal(messages[1].result, "filled");
                assert.deepEqual(JSON.parse(JSON.stringify(worker.fills.pop())), { username: "demo@example.test" });
            }
        } finally {
            tab.url = previous;
            worker.setRequest(undefined);
            worker.setAction("login");
        }
    });

    it("offers a passkey only for a matching conditional request and never fills a password on abort", async () => {
        for (const valid of [false, true]) {
            worker.setRequest({
                operation: "get",
                challenge: "AQID",
                rpId: valid ? "example.com" : "example.org",
                allowCredentials: [],
            });
            const onMessage = event(),
                onDisconnect = event(),
                messages: any[] = [];
            worker.browser.runtime.onConnect.emit({
                name: "padloc-login-picker",
                sender: { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html") },
                onMessage,
                onDisconnect,
                postMessage: (msg: unknown) => messages.push(msg),
                disconnect: () => {},
            });
            onMessage.emit({ unlockId: session[unlockStateKey].unlockId, tabId: 1, url: "https://example.com/login" });
            await flush();
            const bindings = messages[0].bindings;
            assert.equal(bindings.length, valid ? 4 : 3);
            assert.ok(bindings.some((binding: any) => binding.action === "login"));
            const passkey = bindings.find((binding: any) => binding.action === "passkey");
            assert.equal(!!passkey, valid);
            if (valid) {
                assert.equal(passkey.passkeyName, "Example key");
                assert.equal(passkey.key, undefined);
                onDisconnect.emit();
                onMessage.emit(passkey.id);
                await flush();
                assert.equal(worker.fills.length, 1);
            } else onDisconnect.emit();
        }
        worker.setRequest(undefined);
    });

    it("shares unlock state with the extension UI opened in a tab", async () => {
        const sender = {
            id: "padloc-test",
            url: worker.browser.runtime.getURL("popup.html?view=tab#items"),
            tab: { id: 2 },
        };
        const opened = await worker.message({ type: "unlocked", masterKey, accountId: "test-account" }, sender);
        assert.ok(opened?.id);
        assert.equal((await requestKey()).masterKey, masterKey);
        assert.equal((await worker.message({ type: "requestMasterKey" }, sender)).id, opened.id);
        assert.equal(await worker.message({ type: "activity", unlockId: opened.id }, sender), true);
        await worker.message({ type: "locked" }, sender);
        assert.equal(await requestKey(), null);
        assert.ok(worker.notifications.some((msg) => msg.type === "unlockStateCleared"));
        await unlock();
    });

    it("binds helper unlocks to a pending handoff and invalidates them on lock", async () => {
        await worker.message({ type: "locked" });
        session.pl_biometricHandoff = {
            token: "handoff-token",
            accountId: "test-account",
            originWindowId: 1,
            helperWindowId: 20,
            helperTabId: 30,
            expiresAt: clock.now + 60000,
        };
        const source = {
            id: "padloc-test",
            url: worker.browser.runtime.getURL("popup.html?biometric=1&handoff=handoff-token"),
            tab: { id: 30 },
        };
        const msg = { type: "unlocked", masterKey, accountId: "test-account", handoffToken: "handoff-token" };
        assert.equal(await worker.message(msg, { ...source, tab: { id: 31 } }), null);
        assert.equal(await requestKey(), null);
        const result = await worker.message(msg, source);
        assert.ok(result?.id);
        await worker.message({ type: "locked" });
        assert.equal(session.pl_biometricHandoff, undefined);
        assert.equal(await worker.message(msg, source), null);
        assert.equal(await requestKey(), null);
        await unlock();
    });

    it("allows the reopened popup to restore its key while completion is still pending", async () => {
        session.pl_biometricHandoff = {
            token: "reopen-token",
            accountId: "test-account",
            originWindowId: 1,
            helperWindowId: 20,
            helperTabId: 30,
            expiresAt: clock.now + 60000,
        };
        const source = {
            id: "padloc-test",
            url: worker.browser.runtime.getURL("popup.html?biometric=1&handoff=reopen-token"),
            tab: { id: 30 },
        };
        const opened = await worker.message(
            { type: "unlocked", masterKey, accountId: "test-account", handoffToken: "reopen-token" },
            source
        );
        const originalOpen = worker.browser.action.openPopup;
        let restored = false;
        worker.browser.action.openPopup = async () => {
            const state = await requestKey();
            assert.equal(state.masterKey, masterKey);
            assert.equal(state.id, opened.id);
            restored = true;
        };
        try {
            assert.equal(
                await worker.message(
                    { type: "completeBiometricHandoff", token: "reopen-token", unlockId: opened.id },
                    source
                ),
                true
            );
            assert.ok(restored);
            assert.equal(session.pl_biometricHandoff, undefined);
            assert.equal((await requestKey()).masterKey, masterKey);
        } finally {
            worker.browser.action.openPopup = originalOpen;
        }
    });

    it("reopens a locked popup after cancellation and invalidates delayed helper unlocks", async () => {
        session.pl_biometricHandoff = {
            token: "cancel-token",
            accountId: "test-account",
            originWindowId: 1,
            helperWindowId: 20,
            helperTabId: 30,
            expiresAt: clock.now + 60000,
        };
        const source = {
            id: "padloc-test",
            url: worker.browser.runtime.getURL("popup.html?biometric=1&handoff=cancel-token"),
            tab: { id: 30 },
        };
        const originalOpen = worker.browser.action.openPopup;
        let reopened = false;
        worker.browser.action.openPopup = async () => {
            assert.equal(await requestKey(), null);
            reopened = true;
        };
        try {
            assert.equal(
                await worker.message(
                    { type: "abortBiometricHandoff", token: "cancel-token" },
                    { ...source, tab: { id: 31 } }
                ),
                false
            );
            assert.equal(await worker.message({ type: "abortBiometricHandoff", token: "cancel-token" }, source), true);
            assert.ok(reopened);
            assert.equal(session[unlockStateKey], undefined);
            assert.equal(
                await worker.message(
                    { type: "unlocked", masterKey, accountId: "test-account", handoffToken: "cancel-token" },
                    source
                ),
                null
            );
        } finally {
            worker.browser.action.openPopup = originalOpen;
        }
        await unlock();
    });

    it("rejects content scripts, other pages, external senders, and malformed messages", async () => {
        for (const sender of [
            { id: "padloc-test", url: "https://example.com", tab: { id: 1 } },
            { id: "padloc-test", url: worker.browser.runtime.getURL("content.js") },
            { id: "padloc-test", url: worker.browser.runtime.getURL("popup.html.evil"), tab: { id: 2 } },
            { id: "padloc-test", tab: { id: 2 } },
            { id: "another-extension", url: worker.browser.runtime.getURL("popup.html") },
        ]) {
            assert.equal(await worker.message({ type: "requestMasterKey" }, sender), undefined);
            assert.equal(
                await worker.message({ type: "unlocked", masterKey, accountId: "test-account" }, sender),
                undefined
            );
        }
        assert.equal(await worker.message({ type: "unlocked" }), undefined);
        assert.equal(await worker.message(null), undefined);
    });

    it("locks without an alarm at the deadline and rejects delayed activity and fills", async () => {
        const id = session[unlockStateKey].unlockId;
        clock.now = session[unlockStateKey].expiresAt;
        assert.equal(await worker.message({ type: "activity", unlockId: id }), false);
        assert.equal(await requestKey(), null);
        assert.equal(session[unlockStateKey], undefined);
        assert.equal(
            [...worker.menus.values()].some((m) => m.title === "Example Login"),
            false
        );
        worker.browser.contextMenus.onClicked.emit({ menuItemId: "item/test-item/0" });
        await requestKey();
        assert.equal(worker.fills.length, 1);
        assert.ok(worker.notifications.some((msg) => msg.type === "unlockStateCleared"));
    });

    it("propagates alarm and manual locks", async () => {
        await unlock();
        clock.now = session[unlockStateKey].expiresAt;
        worker.browser.alarms.onAlarm.emit({ name: autoLockAlarm });
        assert.equal(await requestKey(), null);
        assert.equal(session[unlockStateKey], undefined);
        await unlock();
        await worker.message({ type: "locked" });
        assert.equal(session[unlockStateKey], undefined);
        assert.equal(worker.alarms.size, 0);
        assert.equal(await requestKey(), null);
        assert.equal(
            [...worker.menus.values()].some((m) => m.title === "Example Login"),
            false
        );
    });

    it("does not renew unlock state that expires during an awaited browser call", async () => {
        await unlock();
        const deadline = session[unlockStateKey].expiresAt;
        const createAlarm = worker.browser.alarms.create;
        worker.browser.alarms.create = async (name, info) => {
            clock.now = deadline;
            return createAlarm(name, info);
        };
        assert.equal(await requestKey(), null);
        assert.equal(session[unlockStateKey], undefined);
        worker.browser.alarms.create = createAlarm;
    });

    it("preserves disabled auto-lock across workers, while browser restart locks", async () => {
        local[stateKey].settings.autoLock = false;
        await worker.message({ type: "state-changed" });
        await unlock();
        assert.equal(session[unlockStateKey].expiresAt, null);
        worker.stop();
        clock.now += 86400000;
        worker = startWorker(local, session, clock);
        assert.equal((await requestKey()).masterKey, masterKey);
        worker.stop();
        session = {}; // The browser clears session storage on restart.
        worker = startWorker(local, session, clock);
        assert.equal(await requestKey(), null);
    });

    it("clears unlock material on account changes and logout", async () => {
        await unlock();
        local[stateKey].account.id = "different-account";
        await worker.message({ type: "state-changed" });
        assert.equal(await requestKey(), null);
        assert.equal(session[unlockStateKey], undefined);
        local[stateKey].account.id = "test-account";
        await unlock();
        await worker.message({ type: "loggedOut" });
        assert.equal(await requestKey(), null);
        assert.equal(session[unlockStateKey], undefined);
        assert.deepEqual(worker.errors, []);
    });
});

describe(`${browserTarget} MV3 package`, () => {
    it("updates inline icons on focus, preference changes and late form replacement without filling", async () => {
        const dom = new JSDOM("<body></body>", {
            url: "https://example.com/login",
            runScripts: "outside-only",
            pretendToBeVisual: true,
        });
        const { window } = dom;
        const { document } = window;
        let mode = "always";
        let expand: "click" | "focus" | undefined;
        let shortcuts = true;
        const requests: string[] = [];
        const runtime = {
            id: "padloc-test",
            onConnect: event(),
            onMessage: event(),
            sendMessage: async (msg: { type: string }) => {
                requests.push(msg.type);
                return (
                    mode !== "never" && {
                        visibility: mode,
                        expand,
                        shortcuts,
                        open: "Open Padloc",
                    }
                );
            },
        };
        Object.assign(window, {
            chrome: { runtime },
            browser: { runtime },
            isSecureContext: true,
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
        });
        document.elementFromPoint = (x, y) =>
            x < 150 ? document.querySelectorAll("input")[Math.floor(y / 40)] : document.body;
        const reveal = document.createElement("button");
        const adjacent = document.createElement("a");
        document.elementsFromPoint = (x, y) => {
            const stack: Element[] = [];
            for (const icon of Array.from(icons())) {
                const left = parseFloat(icon.style.left);
                const top = parseFloat(icon.style.top);
                if (icon.style.display !== "none" && x >= left && x < left + 26 && y >= top && y < top + 26)
                    stack.push(icon);
            }
            if (reveal.isConnected && x >= 120 && x < 136 && y >= 40) stack.push(reveal);
            if (adjacent.isConnected && x >= 150) stack.push(adjacent);
            return [...stack, document.elementFromPoint(x, y)!];
        };
        window.HTMLInputElement.prototype.getBoundingClientRect = function () {
            const top = Array.from(document.querySelectorAll("input")).indexOf(this) * 40;
            return { left: 0, right: 150, top, bottom: top + 32, width: 150, height: 32 } as DOMRect;
        };
        const roots = new WeakMap<Element, ShadowRoot>();
        const attach = window.Element.prototype.attachShadow;
        window.Element.prototype.attachShadow = function (options) {
            const shadow = attach.call(this, options);
            roots.set(this, shadow);
            return shadow;
        };
        const clicks = new WeakMap<HTMLButtonElement, (event: unknown) => void>();
        const addListener = window.HTMLButtonElement.prototype.addEventListener;
        window.HTMLButtonElement.prototype.addEventListener = function (name: string, handler: any, options?: any) {
            if (name === "click") clicks.set(this, handler);
            addListener.call(this, name, handler, options);
        };
        const icons = () => document.querySelectorAll<HTMLSpanElement>("html > span");
        const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
        const refresh = (visibility: string) => {
            mode = visibility;
            return runtime.onMessage.listeners[0]({ type: "refreshLauncher" }, { id: runtime.id });
        };
        try {
            runInContext(readFileSync(resolve(buildDirectory, "content.js"), "utf8"), dom.getInternalVMContext());
            await wait();
            const diagnostics = window.padlocAutofillDiagnostics;
            assert.equal(
                typeof diagnostics,
                process.env.PL_EXTENSION_AUTOFILL_DEBUG === "1" ? "function" : "undefined"
            );
            const snapshot = () => JSON.parse(JSON.stringify(diagnostics()));
            const pair = '<form><input name="user"><label><input type="password" name="password"></label></form>';
            const hit = document.elementFromPoint;
            document.elementFromPoint = () => document.body;
            document.body.innerHTML = pair + pair;
            await wait(160);
            assert.equal(icons().length, 0, "an animation can temporarily obscure a login");
            if (diagnostics) {
                assert.deepEqual(snapshot(), {
                    selection: "no-target",
                    groups: [{ reason: "not-visible" }, { reason: "not-visible" }],
                });
            }
            document.elementFromPoint = hit;
            document.querySelector("form")!.dispatchEvent(new window.Event("animationend"));
            await wait(160);
            assert.equal(icons().length, 4);
            if (diagnostics) {
                const placed = { step: "login", icons: { username: "placed", password: "placed" } };
                assert.deepEqual(snapshot(), { selection: "ambiguous-forms", groups: [placed, placed] });
            }
            assert.equal(document.activeElement, document.body);
            const first = icons()[0];
            assert.equal(first.style.left, "118px", "prefer the inside trailing edge");
            await refresh("always");
            assert.equal(icons()[0], first);
            assert.equal(first.style.left, "118px", "ignore the existing icon when rechecking placement");
            document.body.innerHTML = pair;
            await wait(160);
            assert.equal(icons().length, 2);
            assert.equal(first.isConnected, false);
            await refresh("focus");
            assert.equal(icons().length, 0);
            const [user, password] = Array.from(document.querySelectorAll("input"));
            user.focus();
            await wait();
            assert.equal(icons().length, 1);
            assert.equal(icons()[0].style.top, "3px");
            assert.equal(roots.get(icons()[0])!.querySelector("kbd"), null, "only show shortcuts on picker buttons");
            user.dispatchEvent(
                new window.KeyboardEvent("keydown", { key: "Enter", altKey: true, cancelable: true, bubbles: true })
            );
            assert.ok(!requests.includes("fillShortcut"), "a website cannot synthesize a shortcut");
            const launcher = icons()[0];
            shortcuts = false;
            await refresh("focus");
            assert.equal(icons()[0], launcher, "multiple matches keep the manual launcher");
            shortcuts = true;
            await refresh("focus");
            user.value = "typing";
            user.dispatchEvent(new window.Event("input"));
            user.value = "";
            user.style.direction = "rtl";
            await wait();
            assert.equal(icons()[0].style.left, "6px");
            password.focus();
            await wait();
            assert.equal(icons().length, 1);
            assert.equal(icons()[0].style.top, "43px");
            const form = password.form!;
            assert.equal(icons()[0].style.left, "118px");
            assert.equal(roots.get(icons()[0])!.querySelector('[role="img"]'), null);
            form.append(reveal);
            await wait();
            assert.equal(icons()[0].style.left, "154px", "move outside to avoid the password reveal button");
            form.append(adjacent);
            await wait();
            assert.equal(
                icons()[0].style.display,
                "none",
                "keep adjacent controls usable when both spots are occupied"
            );
            if (diagnostics) {
                const count = requests.length;
                password.value = "private";
                assert.deepEqual(snapshot(), {
                    selection: "login",
                    groups: [{ step: "login", icons: { username: "not-mounted", password: "no-room-for-icon" } }],
                });
                password.value = "";
                assert.equal(requests.length, count, "diagnostics never contact the worker");
            }
            const label = password.closest("label")!;
            label.getBoundingClientRect = () =>
                ({ left: 0, right: 194, top: 36, bottom: 78, width: 194, height: 42 } as DOMRect);
            const occupied = document.elementsFromPoint;
            document.elementsFromPoint = (x, y) => (x >= 194 ? [document.body] : occupied(x, y));
            label.append(adjacent);
            await wait();
            assert.equal(icons()[0].style.left, "198px", "clear a reveal control inside the wrapping label");
            assert.equal(icons()[0].style.display, "");
            document.elementsFromPoint = occupied;
            reveal.remove();
            await wait();
            assert.equal(icons()[0].style.display, "");
            assert.equal(icons()[0].style.left, "118px", "move back inside once the button fits");
            adjacent.remove();
            password.blur();
            assert.equal(icons().length, 0);
            await refresh("never");
            user.focus();
            await wait();
            assert.equal(icons().length, 0);
            await refresh("always");
            assert.equal(icons().length, 2);
            assert.deepEqual([...new Set(requests)], ["inlineLabel"]);
            if (inlinePicker) {
                window.HTMLButtonElement.prototype.getBoundingClientRect = () =>
                    ({ left: 118, top: 3, width: 26, height: 26 } as DOMRect);
                expand = "click";
                await refresh("always");
                password.focus();
                await wait();
                assert.equal(icons().length, 2);
                const host = icons()[0];
                const icon = roots.get(host)!.querySelector("button")!;
                const hit = document.elementFromPoint;
                document.elementFromPoint = (x, y) => (x === 131 && y === 16 ? host : hit(x, y));
                const grants = () => requests.filter((name) => name === "beginInline").length;
                icon.click();
                assert.equal(grants(), 0, "focus and synthetic clicks cannot expand in click mode");
                clicks.get(icon)!({ isTrusted: true, preventDefault() {}, stopPropagation() {} });
                document.elementFromPoint = hit;
                await wait();
                assert.equal(document.activeElement, user);
                assert.equal(grants(), 1);
                expand = "focus";
                await refresh("always");
                assert.equal(grants(), 2, "switching to automatic expansion acts on the focused field");
                password.focus();
                await wait();
                assert.equal(grants(), 3);
                password.blur();
                assert.equal(icons().length, 2);
                await refresh("never");
                assert.equal(icons().length, 0);
                assert.equal(requests.includes("fillShortcut"), false);
                await refresh("always");
            }
            document.querySelector("form")!.action = "https://other.example";
            await wait(160);
            assert.equal(icons().length, 0);
            assert.deepEqual([user.value, password.value], ["", ""]);
        } finally {
            window.close();
        }
    });

    it("requires a real setup click, a trusted view and an unchanged one-use source", async () => {
        const url = "https://example.com/secure";
        const dom = new JSDOM('<code id="setup-key">JBSWY3DPEHPK3PXP</code>', {
            url,
            runScripts: "outside-only",
            pretendToBeVisual: true,
        });
        const { window } = dom;
        const { document } = window;
        const key = document.querySelector("code")!;
        const requests: unknown[] = [];
        const runtime = {
            id: "test",
            getURL: (path: string) => extensionScheme + "://test/" + path,
            onConnect: event(),
            onMessage: event(),
            sendMessage: async (message: any) => {
                requests.push(message);
                return message.type === "inlineLabel"
                    ? { open: "Login", visibility: "always", setup: "Add Authenticator" }
                    : true;
            },
        };
        const sender = { id: runtime.id, url: runtime.getURL("sidebar.html") };
        Object.assign(window, { chrome: { runtime }, browser: { runtime }, isSecureContext: true });
        Object.defineProperty(window, "crypto", { value: webcrypto });
        Object.assign(window.navigator, { userActivation: { isActive: true } });
        const host = () => document.querySelector<HTMLSpanElement>("html > span")!;
        document.hasFocus = () => true;
        document.elementFromPoint = (x) => (x > 150 ? host() : key);
        document.elementsFromPoint = () => [document.body];
        window.HTMLElement.prototype.getBoundingClientRect = function () {
            return this === key
                ? ({ left: 0, right: 150, width: 150, height: 26, top: 0, bottom: 26 } as DOMRect)
                : ({ left: 156, right: 182, width: 26, height: 26, top: 0, bottom: 26 } as DOMRect);
        };
        let trigger: (event: any) => void;
        const add = window.HTMLButtonElement.prototype.addEventListener;
        window.HTMLButtonElement.prototype.addEventListener = function (name: string, handler: any, options?: any) {
            if (name === "click") trigger = handler;
            add.call(this, name, handler, options);
        };
        try {
            runInContext(readFileSync(resolve(buildDirectory, "content.js"), "utf8"), dom.getInternalVMContext());
            await new Promise((resolve) => setTimeout(resolve, 240));
            assert.ok(host());
            const send = runtime.onMessage.listeners[0];
            const read = { type: "readTotpSetup", url };
            trigger!({ isTrusted: false });
            assert.equal(await send(read, sender), undefined);
            const click = () => trigger!({ isTrusted: true, preventDefault() {}, stopPropagation() {} });
            click();
            assert.equal(await send(read, { ...sender, tab: { id: 5 } }), undefined);
            assert.equal(await send(read, { ...sender, url: runtime.getURL("inline.html") }), undefined);
            assert.equal(await send({ ...read, url: url + "2" }, sender), undefined);
            const setup = await send(read, sender);
            assert.equal(setup.value, key.textContent);
            assert.equal(setup.manual, true);
            assert.equal(await send(read, sender), undefined);
            const confirm = (token: string) => send({ type: "confirmTotpSetup", url, token }, sender);
            key.textContent = "A different key";
            assert.equal(await confirm(setup.token), false);
            key.textContent = setup.value;
            click();
            const next = await send(read, { ...sender, url: runtime.getURL("popup.html#/items") });
            assert.equal(await confirm(setup.token), false);
            assert.equal(await confirm(next.token), true);
            assert.equal(await confirm(next.token), false);
            click();
            window.dispatchEvent(new window.Event("pagehide"));
            assert.equal(await send(read, sender), undefined);
            assert.ok(!JSON.stringify(requests).includes(setup.value));
        } finally {
            window.close();
        }
    });

    function popupLoginFixture() {
        const dom = new JSDOM('<form><input name="user"><input type="password" name="password"></form>', {
            url: "https://example.com/login",
            runScripts: "outside-only",
            pretendToBeVisual: true,
        });
        const { window } = dom;
        const { document } = window;
        const inputs = Array.from(document.querySelectorAll("input"));
        const outlined = new Set<HTMLInputElement>();
        const port = {
            onMessage: event(),
            onDisconnect: event(),
            postMessage: (msg: unknown) => replies.push(msg),
            disconnect: () => {},
        };
        const replies: any[] = [];
        const runtime = {
            id: "padloc-test",
            onConnect: event(),
            onMessage: event(),
            connect: () => port,
            sendMessage: async () => false,
        };
        Object.assign(window, { chrome: { runtime }, browser: { runtime }, isSecureContext: true });
        document.elementFromPoint = (_, y) => document.querySelectorAll("input")[Math.floor(y / 40)];
        window.HTMLInputElement.prototype.getBoundingClientRect = function () {
            return {
                left: 0,
                top: Array.from(document.querySelectorAll("input")).indexOf(this) * 40,
                width: 150,
                height: 32,
            } as DOMRect;
        };
        window.HTMLInputElement.prototype.animate = function () {
            outlined.add(this);
            return { cancel: () => outlined.delete(this) } as unknown as Animation;
        };
        runInContext(readFileSync(resolve(buildDirectory, "content.js"), "utf8"), dom.getInternalVMContext());
        const prepare = () =>
            runtime.onMessage.listeners[0]({ type: "prepareFill", token: "probe" }, { id: runtime.id });
        return { window, inputs, port, replies, prepare, outlined };
    }

    it("binds a fresh fill to the current route and rejects a later history change before writing", async () => {
        const { window, inputs, port, replies, prepare } = popupLoginFixture();
        try {
            window.history.pushState(null, "", "/login#/signin");
            assert.equal(await prepare(), true);
            assert.equal(replies[0].documentUrl, window.location.href);
            window.history.replaceState(null, "", "/login?next=account");
            const deliver = () => {
                port.onMessage.emit({ values: { username: "test", password: "example" }, expires: Date.now() + 1000 });
                return replies[replies.length - 1];
            };
            assert.equal(deliver(), "changed");
            assert.deepEqual(
                inputs.map((input) => input.value),
                ["", ""]
            );
            assert.equal(await prepare(), true);
            assert.equal(replies[replies.length - 1].documentUrl, window.location.href);
            assert.equal(deliver(), "filled");
            assert.deepEqual(
                inputs.map((input) => input.value),
                ["test", "example"]
            );
        } finally {
            window.close();
        }
    });

    it("allows a pending passkey on populated login and username steps without writing either field", async () => {
        for (const usernameOnly of [false, true]) {
            const { window, inputs, port, replies, prepare } = popupLoginFixture();
            try {
                const [user, password] = inputs;
                user.autocomplete = "username webauthn";
                user.value = "alex";
                if (usernameOnly) password.remove();
                else password.value = "already filled";
                const request = {
                    operation: "get",
                    challenge: "AQID",
                    allowCredentials: [],
                    userVerification: "required",
                };
                window.dispatchEvent(
                    new window.MessageEvent("message", {
                        source: window as unknown as Window,
                        origin: window.location.origin,
                        data: { channel: pageChannel, type: "conditional", id: webcrypto.randomUUID(), request },
                    })
                );
                const probe = async () => {
                    assert.equal(await prepare(), true);
                    return replies[replies.length - 1].request;
                };
                const deliver = (expires: number) => {
                    port.onMessage.emit({ assertion: { signature: "test" }, expires });
                    return replies[replies.length - 1];
                };
                assert.equal((await probe())?.challenge, request.challenge);
                const begin = () => {
                    port.onMessage.emit({ verifyPasskey: true });
                    assert.equal(replies[replies.length - 1], "verificationReady");
                };
                begin();
                port.onMessage.emit({ values: { username: "unexpected" }, expires: Date.now() + 1000 });
                assert.equal(replies[replies.length - 1], "changed");
                assert.equal(user.value, "alex");
                assert.equal((await probe())?.challenge, request.challenge);
                begin();
                assert.equal(deliver(Date.now() - 1), "changed");
                assert.equal((await probe())?.challenge, request.challenge);
                begin();
                user.value = "edited after selection";
                assert.equal(deliver(Date.now() + 1000), "changed");
                assert.equal((await probe())?.challenge, request.challenge);
                begin();
                assert.equal(deliver(Date.now() + 1000), "filled");
                assert.equal(user.value, "edited after selection");
                assert.equal(password.value, usernameOnly ? "" : "already filled");
                assert.equal(await probe(), undefined);
            } finally {
                window.close();
            }
        }
    });

    it("binds popup previews to the probed inputs even when no field has focus", async () => {
        const { window, inputs, port, replies, prepare, outlined } = popupLoginFixture();
        const { document } = window;
        try {
            assert.equal(await prepare(), true);
            const preview = (role: string | null) => port.onMessage.emit({ preview: role });
            preview("login");
            assert.deepEqual([...outlined], inputs);
            preview("password");
            assert.deepEqual([...outlined], [inputs[1]]);
            preview(null);
            assert.equal(outlined.size, 0);
            assert.equal(document.activeElement, document.body);
            assert.deepEqual(
                inputs.map((input) => input.value),
                ["", ""]
            );
            assert.equal(replies.length, 1);
            preview("username");
            port.onMessage.emit({ values: { username: "test", password: "example" }, expires: Date.now() + 1000 });
            assert.equal(outlined.size, 0);
            assert.equal(replies[1], "filled");
            assert.equal(await prepare(), true);
            preview("login");
            assert.equal(outlined.size, 2);
            inputs[1].replaceWith(inputs[1].cloneNode());
            preview("login");
            assert.equal(outlined.size, 0);
            assert.equal(await prepare(), true);
            preview("password");
            assert.equal(outlined.size, 1);
            port.onDisconnect.emit();
            assert.equal(outlined.size, 0);
            preview("password");
            assert.equal(outlined.size, 0);
        } finally {
            window.close();
        }
    });

    it("keeps the page credential hooks available and delegates ordinary requests to the browser", async () => {
        const create = async () => "native create";
        const get = async () => "native get";
        let wrapper = { create, get };
        const navigator = Object.create({
            get credentials() {
                return wrapper;
            },
        });
        const window = { top: {} };
        window.top = window;
        runInNewContext(readFileSync(resolve(buildDirectory, "passkey-page.js"), "utf8"), {
            navigator,
            window,
            location: { origin: "https://example.com" },
            URL,
            PublicKeyCredential: class {},
        });

        // Simulate WebKit recreating a collected wrapper after document_start.
        if (isSafari) wrapper = { create, get };
        assert.notEqual(navigator.credentials.create, create);
        assert.notEqual(navigator.credentials.get, get);
        assert.equal(await navigator.credentials.create({}), "native create");
        assert.equal(await navigator.credentials.get({}), "native get");
    });

    it("keeps native conditional mediation alive until success or abort", async () => {
        const listeners = new Set<(e: unknown) => void>();
        const messages: any[] = [];
        const win: any = {
            addEventListener: (_: string, fn: (e: unknown) => void) => listeners.add(fn),
            removeEventListener: (_: string, fn: (e: unknown) => void) => listeners.delete(fn),
            postMessage: (msg: unknown) => messages.push(msg),
        };
        win.top = win;
        let native!: (value: string) => void;
        let signal!: AbortSignal;
        const credentials: any = {
            create: () => {},
            get: (opts: CredentialRequestOptions) =>
                new Promise((resolve, reject) => {
                    signal = opts.signal!;
                    native = resolve;
                    signal.addEventListener("abort", () => reject(signal.reason));
                }),
        };
        const location = { origin: "https://example.com", protocol: "https:" };
        runInNewContext(readFileSync(resolve(buildDirectory, "passkey-page.js"), "utf8"), {
            navigator: { credentials },
            window: win,
            location,
            URL,
            PublicKeyCredential: class {},
            AuthenticatorAssertionResponse: class {},
            crypto: webcrypto,
            AbortController,
            Uint8Array,
            atob,
            btoa,
            clearTimeout,
            DOMException,
        });
        const opts = { mediation: "conditional", publicKey: { challenge: new Uint8Array([1, 2, 3]) } };
        const first = credentials.get(opts);
        assert.equal(messages[0].type, "conditional");
        native("native");
        assert.equal(await first, "native");
        assert.equal(messages[1].type, "cancel");
        const abort = new AbortController();
        const second = credentials.get({ ...opts, signal: abort.signal });
        abort.abort();
        await assert.rejects(second, { name: "AbortError" });
        assert.equal(listeners.size, 0);
        const third = credentials.get(opts);
        const { id } = messages[messages.length - 1];
        const credential = {
            id: "AQ",
            signature: "AQ",
            userHandle: "Ag",
            clientDataJSON: "Aw",
            authenticatorData: "BA",
        };
        listeners.forEach((fn) =>
            fn({
                source: win,
                origin: location.origin,
                data: { id, channel: "padloc-passkey-extension", result: { status: "success", credential } },
            })
        );
        assert.equal((await third).id, "AQ");
        assert.ok(signal.aborted);
        assert.equal(listeners.size, 0);
    });

    it("paints the popup and sidebar with the startup theme before loading the app", () => {
        const script = readFileSync(resolve(buildDirectory, "startup-theme.js"), "utf8");
        for (const page of isSafari ? ["popup"] : ["popup", "sidebar"]) {
            const html = readFileSync(resolve(buildDirectory, page + ".html"), "utf8");
            assert.match(html, /<meta name="color-scheme" content="light dark"/);
            assert.match(html, /<script src="startup-theme\.js"><\/script>[\s\S]*popup\.js/);
            assert.match(html, /<body class="starting">/);
            assert.doesNotMatch(html, /spinner/);
        }
        for (const theme of ["dark", "light", "auto", "invalid", null]) {
            const style = { colorScheme: "" };
            const localStorage = { getItem: () => theme };
            runInNewContext(script, { document: { documentElement: { style } }, localStorage });
            assert.equal(style.colorScheme, theme === "light" || theme === "dark" ? theme : "");
        }
        // Disabled extension storage must not block startup.
        runInNewContext(script, {});
    });

    it("declares MV3 APIs and exposes only packaged content-script resources", () => {
        const directory = buildDirectory;
        const manifest = JSON.parse(readFileSync(resolve(directory, "manifest.json"), "utf8"));
        assert.equal(manifest.manifest_version, 3);
        assert.equal(
            manifest.content_scripts.some(
                (script: any) => script.js.includes("content.js") && script.matches.includes("http://localhost/*")
            ),
            harbor
        );
        for (const script of ["content.js", "background.js", "passkey-page.js"]) {
            const bundle = readFileSync(resolve(directory, script), "utf8");
            assert.equal(bundle.includes("http://localhost:3219"), harbor, script);
            if (!harbor) assert.ok(!bundle.includes("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), script);
        }
        if (browserTarget !== "firefox") {
            assert.equal(manifest.background.service_worker, "background.js");
        } else {
            assert.deepEqual(manifest.background, { scripts: ["background.js"] });
        }
        assert.equal("version_name" in manifest, browserTarget === "chromium");
        assert.equal(manifest.browser_action, undefined);
        assert.ok(manifest.action.default_popup);
        assert.deepEqual(Object.keys(manifest.commands), ["_execute_action"]);
        for (const permission of ["activeTab", "scripting"]) assert.ok(!manifest.permissions.includes(permission));
        assert.ok(manifest.content_security_policy.extension_pages.includes("frame-src 'self' blob:"));
        const resources = (manifest.web_accessible_resources || []).flatMap((group: any) => group.resources);
        assert.deepEqual(resources, inlinePicker ? ["inline.html"] : []);
        for (const weight of [400, 600]) assert.ok(existsSync(resolve(directory, `Nunito-${weight}.woff2`)));
        assert.equal(existsSync(resolve(directory, "inline.html")), inlinePicker);
        assert.equal(existsSync(resolve(directory, "inline.js")), inlinePicker);
        if (inlinePicker)
            assert.deepEqual(
                manifest.web_accessible_resources.find((g: any) => g.resources.includes("inline.html")),
                {
                    resources: ["inline.html"],
                    matches: harbor ? ["https://*/*", "http://localhost/*"] : ["https://*/*"],
                }
            );
        if (!isSafari) {
            assert.match(readFileSync(resolve(directory, "sidebar.html"), "utf8"), /popup\.js/);
        }
        assert.ok(!resources.some((r: string) => /popup|sidebar|background|\.js$/.test(r)));
        for (const resource of resources) {
            assert.ok(existsSync(resolve(directory, resource)), `Missing content resource: ${resource}`);
        }
        for (const { js } of manifest.content_scripts || []) {
            for (const script of js) {
                assert.ok(existsSync(resolve(directory, script)), `Missing content script: ${script}`);
            }
        }
    });
});
