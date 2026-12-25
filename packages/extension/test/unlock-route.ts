/// <reference path="../../app/types/dom.d.ts" />
/// <reference path="../../app/types/imports.d.ts" />
import { strict as assert } from "assert";
import { StubPlatform, setPlatform } from "@padloc/core/src/platform";
const { JSDOM } = require("jsdom");
const Module = require("module");

const shop = "https://shop.test/";
const bank = "https://bank.test/";
const other = "https://other.test/";

describe("popup route after unlocking", () => {
    const dom = new JSDOM(`<svg class="spinner"></svg>`, { url: "https://extension.test/popup.html" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const account = { locked: true };
    let activeTab: string;
    let popup: any;
    let app: any;
    let router: any;

    function setGlobal(name: string, value: unknown) {
        previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }

    before(function () {
        this.timeout(60000);
        setPlatform(new StubPlatform());
        for (const name of Object.getOwnPropertyNames(dom.window)) {
            if (!(name in globalThis) || ["window", "history", "CustomEvent"].includes(name)) {
                setGlobal(name, dom.window[name]);
            }
        }
        setGlobal("SVGCircleElement", class {});

        const browser = {
            runtime: {
                sendMessage: async () => null,
                onMessage: { addListener() {} },
                getURL: (path: string) => `https://extension.test/${path}`,
            },
            tabs: { query: async () => [{ url: activeTab }] },
        };
        const loadModule = Module._load;
        Module._load = (id: string, ...args: unknown[]) => {
            if (id === "webextension-polyfill") return browser;
            // Styles and images are bundled by webpack
            return /\.(css|svg|png|jpg|txt|md)$/.test(id) ? "" : loadModule(id, ...args);
        };
        const { ExtensionApp } = require("../src/app");
        ({ app, router } = require("@padloc/app/src/globals"));
        Module._load = loadModule;

        const load = ExtensionApp.prototype.load;
        ExtensionApp.prototype.load = function () {
            return (this.ready = load.call(this));
        };
        Object.assign(app.state, { session: {}, account });
        app.load = app.fetchAccount = app.fetchAuthInfo = async () => {};
        app.getItemsForUrl = (url: string) => (account.locked || url === other ? [] : [{ item: { id: url } }]);
    });

    after(() => {
        for (const [name, descriptor] of previous) {
            descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete (globalThis as any)[name];
        }
        dom.window.close();
    });

    afterEach(close);

    // Route handlers are debounced
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    async function open(tab: string, locked: boolean) {
        activeTab = tab;
        account.locked = locked;
        router.go("", {}, true);
        popup = document.createElement("pl-extension-app");
        Object.defineProperty(popup, "_wrapper", { value: document.createElement("div") });
        router.addEventListener("route-changed", popup._routeHandler);
        await popup.ready;
        await settle();
    }

    function close() {
        router.removeEventListener("route-changed", popup._routeHandler);
        popup._saveRouterState = async () => {};
    }

    /** Leaves the popup at the given route and opens it again after it has been locked */
    async function reopenLocked(tab: string, path = "items", params = {}) {
        await open(shop, false);
        router.go(path, params);
        await settle();
        close();
        await open(tab, true);
        assert.equal(router.path, "unlock");
    }

    /** Navigates like the unlock view does */
    async function unlock(path = "") {
        account.locked = false;
        router.go(path, router.params);
        await settle();
    }

    function assertRoute(path: string, params = {}) {
        assert.deepEqual([router.path, router.params], [path, params]);
    }

    it("shows the items for the active tab", async () => {
        await reopenLocked(shop);
        await unlock();
        assertRoute("items", { host: "true" });
    });

    it("shows all items if none match the active tab", async () => {
        await reopenLocked(other);
        await unlock();
        assertRoute("items");
    });

    it("restores a search unless the active tab has new matching items", async () => {
        await reopenLocked(shop, "items", { search: "test" });
        await unlock();
        assertRoute("items", { search: "test" });
        close();

        await reopenLocked(bank, "items", { search: "test" });
        await unlock();
        assertRoute("items", { host: "true" });
    });

    it("shows the items for the active tab if another window unlocked the app", async () => {
        await reopenLocked(shop);
        close();
        await open(shop, false);
        assertRoute("items", { host: "true" });
    });

    it("keeps the invite route", async () => {
        await reopenLocked(shop);
        router.go("unlock", {});
        await settle();
        await unlock("invite/org/invite");
        assert.equal(router.path, "invite/org/invite");
    });

    /** Opens the item of a passkey just saved for the active tab, making it a new match */
    async function openSavedPasskey(locked: boolean) {
        await open(other, false);
        router.go("settings", {});
        await settle();
        account.locked = locked;
        activeTab = shop;
        await popup._openSavedPasskey("saved");
        await settle();
    }

    it("opens the item of a saved passkey", async () => {
        await openSavedPasskey(false);
        assertRoute("items/saved");
        close();

        await openSavedPasskey(true);
        assert.equal(router.path, "unlock");
        await unlock();
        assertRoute("items/saved");
    });

    it("opens the item of a saved passkey after reopening the locked popup", async () => {
        for (const locked of [true, false]) {
            await openSavedPasskey(true);
            close();
            await open(shop, locked);
            if (locked) await unlock();
            assertRoute("items/saved");
            close();
        }
        // Once opened, it's a saved page like any other
        await open(bank, true);
        await unlock();
        assertRoute("items", { host: "true" });
    });

    it("doesn't look for matching items in the passkey approval popup", async () => {
        await reopenLocked(bank);
        Object.defineProperty(popup, "_passkeyApprovalToken", { value: "token" });
        await unlock();
        assertRoute("items");
    });

    it("clears the saved matching items when logging out", async () => {
        await open(shop, false);
        Object.assign(app.state, { session: null, account: null });
        account.locked = true;
        router.go("login", {});
        await settle();
        assert.deepEqual((await popup._getRouterState()).lastMatchingItems, []);
    });
});
