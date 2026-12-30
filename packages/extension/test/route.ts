import { createViewSwitcher, persistentRoute } from "../src/lib/view";
import { strict as assert } from "assert";
import { Router } from "@padloc/app/src/lib/route";
const { JSDOM } = require("jsdom");
describe("extension fragment routing", () => {
    it("only persists durable navigation, including the destination after unlock", () => {
        const params = {
            host: "true",
            search: "private query",
            tag: "personal",
            email: "private@example.test",
            pendingAuthData: "sensitive",
            recent: "true",
        };
        assert.deepEqual(persistentRoute({ path: "items/item", params }), {
            path: "items/item",
            params: { recent: "true" },
        });
        assert.deepEqual(persistentRoute({ path: "unlock", params: { ...params, next: "items/item" } }), {
            path: "unlock",
            params: { next: "items/item", recent: "true" },
        });
        assert.deepEqual(persistentRoute({ path: "settings/extension", params }), {
            path: "settings/extension",
            params: {},
        });
        assert.deepEqual(persistentRoute({ path: "invite/private", params }), { path: "", params: {} });
        assert.deepEqual(persistentRoute(undefined), { path: "", params: {} });
    });

    it("preserves the trusted popup pathname through routes and parameters", () => {
        const dom = new JSDOM("", { url: "https://extension.test/popup.html" });
        const previous = {
            window: globalThis.window,
            history: globalThis.history,
            CustomEvent: globalThis.CustomEvent,
        };
        Object.assign(globalThis, {
            window: dom.window,
            history: dom.window.history,
            CustomEvent: dom.window.CustomEvent,
        });
        try {
            const router = new Router("/", true);
            router.go("unlock", { email: "test@example.test" }, true);
            assert.equal(dom.window.location.pathname, "/popup.html");
            assert.equal(router.path, "unlock");
            assert.equal(router.params.email, "test@example.test");
            router.setParams({ search: "a?b&c" });
            assert.equal(router.params.search, "a?b&c");
            router.go("items", { vault: "test" });
            assert.equal(dom.window.location.pathname, "/popup.html");
            const restored = new Router("/", true);
            assert.equal(restored.path, "items");
            assert.equal(restored.params.vault, "test");
        } finally {
            Object.assign(globalThis, previous);
            dom.window.close();
        }
    });
});

describe("switching extension views", () => {
    const fixture = (current: "popup" | "sidebar", reject = false) => {
        const events: string[] = [];
        const record = async (target: string) => {
            events.push(target);
            if (reject && target.startsWith("open")) throw new Error("disabled");
        };
        const api = {
            windows: { getCurrent: async () => ({ id: 42 }) },
            storage: { local: { set: ({ openPadlocIn }: { openPadlocIn: string }) => record("save " + openPadlocIn) } },
            action: { openPopup: ({ windowId }: { windowId: number }) => record("open popup " + windowId) },
            runtime: {
                sendMessage: async ({ type, windowId, ...route }: { type: string; windowId: number }) => {
                    if (type === "rememberViewRoute") {
                        assert.deepEqual(route, { path: "settings/extension", params: {}, unlockId: "test" });
                        return record("remember route " + windowId);
                    }
                    assert.equal(type, "switchToPopup");
                    await record("open via worker " + windowId);
                    return true;
                },
            },
        };
        const view = createViewSwitcher(
            api as any,
            current,
            {
                open: ({ windowId }) => record("open sidebar " + windowId),
                close: ({ windowId }) => record("close sidebar " + windowId),
                setPanelBehavior: async () => {},
            },
            () => events.push("close popup")
        );
        return { view, events };
    };
    it("opens the panel during the click and closes the popup only after success", async () => {
        const { view, events } = fixture("popup");
        await Promise.resolve();
        const opened = view.open("sidebar");
        assert.deepEqual(events, ["save sidebar", "open sidebar 42"]);
        await opened;
        assert.equal(view.preferred, "sidebar");
        assert.equal(events[events.length - 1], "close popup");
    });
    it("hands the switch to the worker before the sidebar document is destroyed", async () => {
        const { view, events } = fixture("sidebar");
        await Promise.resolve();
        await view.open("popup");
        assert.deepEqual(events, ["save popup", "open via worker 42"]);
        assert.equal(view.preferred, "popup");
    });
    it("stages the current page before either view opens and respects unsaved edits", async () => {
        for (const current of ["popup", "sidebar"] as const) {
            const { view, events } = fixture(current);
            await Promise.resolve();
            const next = current === "popup" ? "sidebar" : "popup";
            view.getRoute = () => ({ path: "settings/extension", params: {}, unlockId: "test" });
            view.canSwitch = () => false;
            await view.open(next);
            assert.deepEqual(events, []);
            view.canSwitch = () => true;
            await view.open(next);
            assert.deepEqual(events.slice(0, 3), [
                "save " + next,
                "remember route 42",
                next === "popup" ? "open via worker 42" : "open sidebar 42",
            ]);
        }
    });
    it("rolls back failed switches and leaves the original view open", async () => {
        for (const current of ["popup", "sidebar"] as const) {
            const { view, events } = fixture(current, true);
            await Promise.resolve();
            await assert.rejects(view.open(current === "sidebar" ? "popup" : "sidebar"));
            assert.equal(view.preferred, current);
            assert.equal(events[events.length - 1], "save " + current);
            assert.ok(!events.some((event) => event.startsWith("close")));
        }
    });
});
