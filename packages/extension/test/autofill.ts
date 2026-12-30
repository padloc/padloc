import type { ReactiveController } from "lit";
import { loginFrames, permissionKey, sameFrame } from "../src/lib/autofill/frames";
import { setupCandidate } from "../src/content/autofill/totp-launcher";
import { destinations, saveSetup } from "../src/lib/autofill/totp-setup";
import { AppState, type App } from "@padloc/core/src/app";
import { activeTabOrigin, setActiveTab, tabIcon } from "../src/lib/active-tab";
import { ExtensionPreferences, normalizePreferences } from "../src/lib/preferences";
import { Passkey } from "@padloc/core/src/passkey";
import { strict as assert } from "assert";
import { JSDOM } from "jsdom";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";

import { loginDocument, observeSidebar } from "./login-document";
import { outline, placement, unchanged } from "../src/content/autofill/placement";
import { loginOptions } from "../src/lib/autofill/options";
import { HoverReveal } from "@padloc/app/src/lib/hover-reveal";
import { startFieldDrag } from "@padloc/app/src/lib/field-drag";
import { Vault } from "@padloc/core/src/vault";
import { ActionPreviewController } from "../src/controllers/action-preview";
import { faviconForUrl, itemIcon } from "@padloc/app/src/lib/item-icon";
import { canAutofill, detailActions, listActions, tabSuggestions } from "../src/lib/autofill/list";
import { ShortcutTarget } from "../src/content/autofill/shortcut";
import { SidebarTarget, focusedRole } from "../src/content/autofill/sidebar-target";
import { prepare } from "../src/content/autofill/write";
import { allowsManualIdentifier as allowsText, detectLogin } from "../src/content/autofill/dom";

describe("embedded login destinations", () => {
    const page = "https://account.example.co.uk/";
    const top = {
        frameId: 0,
        documentId: "root",
        frameType: "outermost_frame",
        documentLifecycle: "active",
        parentFrameId: -1,
        url: page,
    };
    const child = {
        ...top,
        frameId: 1,
        documentId: "child",
        parentDocumentId: "root",
        parentFrameId: 0,
        frameType: "sub_frame",
        url: "https://identity.example.co.uk/login",
    };
    it("binds direct secure children to both documents and their exact URL", () => {
        const [frame] = loginFrames(page, [top, child]);
        assert.equal(frame.origin, "https://identity.example.co.uk");
        assert.equal(loginFrames(page, [top, { ...child, url: page }]).length, 1);
        for (const patch of [
            { parentDocumentId: "stale" },
            { documentId: "" },
            { frameType: "fenced_frame" },
            { parentFrameId: 2 },
            { documentLifecycle: "prerender" },
            { errorOccurred: true },
        ]) {
            assert.deepEqual(loginFrames(page, [top, { ...child, ...patch }]), []);
        }
        for (const patch of [
            { frameId: 3 },
            { parentDocumentId: "new" },
            { documentId: "new" },
            { url: child.url + "?changed" },
            { origin: "https://other.example.co.uk" },
        ]) {
            assert.equal(sameFrame(frame, { ...frame, ...patch }), false);
        }
        assert.deepEqual(loginFrames(page + "changed", [top, child]), []);
    });
    it("rejects unrelated domains, private tenants, opaque and insecure frames and cross-origin port changes", () => {
        for (const url of [
            "https://other.co.uk",
            "https://example.co.uk.evil.com",
            "about:blank",
            "data:text/html,test",
            "http://example.co.uk",
            "https://login.example.co.uk:9443",
            "https://u@example.co.uk",
        ]) {
            assert.deepEqual(loginFrames(page, [top, { ...child, url }]), []);
        }
        const url = "https://a.github.io/";
        assert.deepEqual(
            loginFrames(url, [
                { ...top, url },
                { ...child, url: "https://b.github.io/" },
            ]),
            []
        );
    });
    it("never shares approvals across accounts, vaults, items or origin pairs", async () => {
        const key = (a = "a", v = "v", i = "i", p = page, c = child.url) =>
            permissionKey(a, { vaultId: v, itemId: i }, p, c);
        const first = await key();
        assert.equal(first, await key());
        for (const other of [
            key("b"),
            key("a", "w"),
            key("a", "v", "j"),
            key("a", "v", "i", child.url, page),
            key("a", "v", "i", page, page),
        ]) {
            assert.notEqual(first, await other);
        }
    });
});

describe("extension preferences", () => {
    it("migrates only missing keys and ignores stale app snapshots", async () => {
        for (const enabled of [true, false]) {
            assert.equal(normalizePreferences({ extensionHighlight: enabled }).extensionAutofillFromApp, true);
            const state = { kind: "appstate", id: "app-state" };
            const legacy = {
                extensionInline: false,
                extensionBadge: false,
                extensionInlineAction: "sidebar",
                extensionAutofillFromApp: false,
            };
            const data: Record<string, unknown> = { "appstate_app-state": { settings: legacy }, openPadlocIn: "popup" };
            const local = {
                get: async (keys: string | string[]) =>
                    Object.fromEntries(
                        [keys]
                            .flat()
                            .filter((key) => key in data)
                            .map((key) => [key, data[key]])
                    ),
                set: async (changes: Record<string, unknown>) => {
                    Object.assign(data, changes);
                },
            };
            const prefs = new ExtensionPreferences();
            await prefs.load(local as any, state);
            assert.deepEqual(prefs.current, {
                extensionInline: "never",
                extensionBadge: false,
                openPadlocIn: "popup",
                extensionAutofillFromApp: false,
            });
            legacy.extensionAutofillFromApp = true;
            const another = new ExtensionPreferences();
            await another.load(local as any, state);
            assert.equal(another.current.extensionAutofillFromApp, false);
            another.update({ extensionAutofillFromApp: { newValue: true } });
            assert.equal(another.current.extensionAutofillFromApp, true);
        }
    });
    it("maps legacy button preferences to supported controls", () => {
        assert.equal(normalizePreferences({ extensionInline: true }).extensionInline, "focus");
        assert.equal(normalizePreferences({ extensionInline: "click" }, true).extensionInline, "click");
        assert.equal(normalizePreferences({ extensionInline: "click" }, false).extensionInline, "always");
        assert.equal(normalizePreferences({ extensionInline: "always" }, true).extensionInline, "focus");
    });
});

describe("inline picker placement", () => {
    const username = { left: 20, top: 200, right: 320, bottom: 240 };
    const password = { ...username, top: 290, bottom: 330 };
    const button = { left: 288, top: 207, right: 314, bottom: 233 };
    it("expands beside the icon on wide pages and above or below the pair on narrow pages", () => {
        const pair = [username, password];
        const right = placement(pair, button, 920, 620)!;
        assert.ok(right.left > username.right);
        assert.ok(right.top <= button.top);
        const above = placement(pair, button, 380, 620)!;
        assert.ok(above.top + above.height < username.top);
        assert.ok(above.left >= 0 && above.left + above.width <= 380);
        const below = placement(pair, { ...button, top: 297, bottom: 323 }, 380, 620)!;
        assert.ok(below.top > password.bottom && below.top + below.height <= 620);
        assert.equal(below.height, above.height);
    });
    it("prefers above for passkey inputs, then a free side, then below", () => {
        const above = placement([username], button, 920, 620, true)!;
        assert.ok(above.top + above.height < username.top);
        assert.ok(placement([username], button, 380, 620)!.top > username.bottom);
        const high = { ...username, top: 40, bottom: 80 };
        const anchor = { ...button, top: 47, bottom: 73 };
        assert.ok(placement([high], anchor, 920, 620, true)!.left > high.right);
        assert.ok(placement([high], anchor, 380, 620, true)!.top > high.bottom);
        assert.equal(placement([high], anchor, 380, 180, true), undefined);
        const lower = { ...button, top: 297, bottom: 323 };
        assert.ok(placement([username, password], lower, 380, 620, true)!.top > password.bottom);
    });
    it("grows one continuous outline from the 26px button in all four directions", () => {
        for (const panel of [
            { left: 326, top: 207, right: 658, bottom: 321 },
            { left: -50, top: 119, right: 282, bottom: 233 },
            { left: 6, top: 246, right: 338, bottom: 360 },
            { left: 6, top: 80, right: 338, bottom: 194 },
        ]) {
            for (const progress of [0, 0.25, 0.75, 1]) {
                const d = outline(button, panel, progress);
                assert.equal(d.match(/M/g)?.length, 1);
                assert.equal(d.match(/Z/g)?.length, 1);
                assert.doesNotMatch(d, /NaN|Infinity/);
                const points = Array.from(d.matchAll(/(-?[0-9.]+) (-?[0-9.]+)/g), ([, x, y]) => [Number(x), Number(y)]);
                for (const [axis, low, high] of [
                    [0, "left", "right"],
                    [1, "top", "bottom"],
                ] as const) {
                    const values = points.map((pair) => pair[axis]);
                    assert.equal(Math.min(...values), Math.min(0, panel[low] - button[low]) * progress || 0);
                    assert.equal(Math.max(...values), 26 + Math.max(0, panel[high] - button[high]) * progress);
                }
            }
        }
    });
    it("requires a completely visible, stationary rectangle", () => {
        assert.equal(placement([username], button, 280, 620), undefined);
        assert.equal(placement([username, password], button, 365, 340)!.height, 142);
        assert.equal(placement([username], button, 365, 340)!.height, 142);
        assert.equal(placement([{ ...username, top: -1 }], button, 900, 620), undefined);
        assert.equal(placement([{ ...username, top: 2, bottom: 238 }], button, 360, 245), undefined);
        assert.ok(unchanged(button, button));
        assert.ok(!unchanged(button, { ...button, left: button.left + 1 }));
    });
});

describe("field drag data", () => {
    for (const view of ["list", "detail"]) {
        it(`only exports a rendered code belonging to the dragged TOTP field in the ${view} view`, () => {
            const { window } = new JSDOM("<div></div>");
            const row = window.document.querySelector("div")!;
            const root = view === "detail" ? row.attachShadow({ mode: "open" }) : row;
            const field = new Field({ type: FieldType.Totp, value: "private setup key" });
            const written: string[] = [];
            const drag = () => {
                const event = new window.Event("dragstart", { cancelable: true });
                Object.assign(event, {
                    dataTransfer: {
                        setData(type: string, value: string) {
                            assert.equal(type, "text/plain");
                            written.push(value);
                        },
                    },
                });
                const allowed = row.dispatchEvent(event);
                assert.equal(row.classList.contains("dragging"), allowed);
                row.dispatchEvent(new window.Event("dragend"));
                assert.equal(row.classList.contains("dragging"), false);
                return allowed;
            };
            row.addEventListener("dragstart", (event) => startFieldDrag(event, field));
            assert.equal(drag(), false);
            const renderer = Object.assign(window.document.createElement("pl-totp"), {
                secret: field.value,
                currentToken: "",
            });
            root.appendChild(renderer);
            assert.equal(drag(), false);
            renderer.currentToken = "invalid";
            assert.equal(drag(), false);
            renderer.currentToken = "012345";
            renderer.secret = "different key";
            assert.equal(drag(), false);
            assert.deepEqual(written, []);
            renderer.secret = field.value;
            assert.equal(drag(), true);
            assert.deepEqual(written, ["012345"]);
            field.type = FieldType.Username;
            field.value = "ordinary username";
            assert.equal(drag(), true);
            assert.deepEqual(written, ["012345", "ordinary username"]);
            window.close();
        });
    }
});

describe("sidebar hover reveal", () => {
    it("reveals just the hovered field while the page owns focus and masks it on leave", async () => {
        const { window } = new JSDOM("<div></div><div></div>", { pretendToBeVisual: true });
        const [first, second] = Array.from(window.document.querySelectorAll("div"));
        const hover = new HoverReveal();
        hover.validate = async () => true;
        assert.equal(window.document.hasFocus(), false);
        const shown = new Set<string>();
        const track = (name: string) => (visible: boolean) => visible ? shown.add(name) : shown.delete(name);
        await hover.start(first, track("first"));
        assert.deepEqual([...shown], ["first"]);
        await hover.start(second, track("second"));
        hover.end(first);
        assert.deepEqual([...shown], ["second"]);
        hover.end(second);
        assert.equal(shown.size, 0);
        window.close();
    });

    it("ignores expired sessions and delayed approvals after leaving, locking or recycling a row", async () => {
        const { window } = new JSDOM("<div></div>", { pretendToBeVisual: true });
        const field = window.document.querySelector("div")!;
        const hover = new HoverReveal();
        const neverReveal = (visible: boolean) => assert.equal(visible, false);
        hover.validate = async () => false;
        await hover.start(field, neverReveal);
        hover.validate = async () => {
            throw new Error("worker unavailable");
        };
        await hover.start(field, neverReveal);
        hover.validate = async () => true;
        for (const cancel of [() => hover.end(field), () => hover.end(), () => field.remove()]) {
            const pending = hover.start(field, neverReveal);
            cancel();
            await pending;
        }
        window.close();
    });
});

describe("suggestion favicons", () => {
    it("uses only the hostname for both active origins and saved addresses without a scheme", () => {
        const expected = "https://icons.duckduckgo.com/ip3/example.com.ico";
        for (const address of [
            "https://Example.com:8443",
            "example.com/login?next=https://other.com",
            "*.example.com",
        ]) {
            assert.equal(faviconForUrl(address), expected);
        }
        const item = new VaultItem({
            fields: [new Field({ type: FieldType.Url, value: "example.com/a?key=private" })],
        });
        assert.equal(itemIcon(item, true, "example.com").favicon, expected);
        assert.equal(itemIcon(item, true, "other.com").favicon, undefined);
        assert.equal(itemIcon(item, false).favicon, undefined);
    });

    it("skips missing, invalid, local and credential-bearing addresses", () => {
        for (const url of [
            undefined,
            "not a URL",
            "http://localhost:3219",
            "127.0.0.1",
            "vault.internal",
            "demo.test",
            "http://[::1]",
            "https://user:password@example.com",
            "file://example.com/path",
        ]) {
            assert.equal(faviconForUrl(url), undefined);
        }
    });
});

describe("active tab list", () => {
    const origin = "https://example.com";
    function fixture() {
        const vault = Object.assign(new Vault(), { id: "vault" });
        const item = new VaultItem({
            id: "one",
            name: "Login",
            fields: [
                new Field({ type: FieldType.Url, value: origin }),
                new Field({ type: FieldType.Username, name: "Account", value: "alex" }),
                new Field({ type: FieldType.Email, name: "Account", value: "alex@example.com" }),
                new Field({ type: FieldType.Password, value: "secret" }),
            ],
        });
        vault.items.update(item);
        const app = { getVault: (id: string) => (id === vault.id ? vault : undefined) };
        const common = { itemId: item.id, vaultId: vault.id, updated: item.updated.getTime() };
        const data = {
            origin,
            action: "login" as const,
            focused: "username" as const,
            bindings: [
                { ...common, id: "pair", action: "login" as const },
                { ...common, id: "handle", action: "username" as const, index: 1 },
                { ...common, id: "email", action: "username" as const, index: 2 },
                { ...common, id: "pw", action: "password" as const, index: 3 },
            ],
        };
        return { app, item, data };
    }

    it("keeps login and passkey choices separate on one item and distinguishes multiple accounts", () => {
        const { app, item, data } = fixture();
        const calls: string[] = [];
        item.passkeys = ["alex", "sam"].map((userName) => Object.assign(new Passkey(), { userName }));
        const keys = item.passkeys.map(({ userName }) => ({
            ...data.bindings[0],
            id: userName,
            action: "passkey" as const,
            passkeyName: userName,
        }));
        const result = listActions(app, { ...data, bindings: [...data.bindings, ...keys] }, (_, id) => calls.push(id));
        const row = result.rows.get(item)!;
        assert.equal(result.additionalItems.length, 1);
        assert.equal(row.login?.label, "Fill Login");
        assert.deepEqual(
            row.passkeys.map((key) => [key.label, key.account]),
            [
                ["Use Passkey", "alex"],
                ["Use Passkey", "sam"],
            ]
        );
        row.passkeys[1].run({} as MouseEvent);
        assert.deepEqual(calls, ["sam"]);
    });

    it("merges passkey-only matches once and drops them on lock, item replacement or origin change", () => {
        const { app, item, data } = fixture();
        item.passkeys = [Object.assign(new Passkey(), { userName: "alex" })];
        const actions = listActions(
            app,
            { ...data, bindings: [{ ...data.bindings[0], action: "passkey", passkeyName: "alex" }] },
            () => {}
        );
        const entry = actions.additionalItems[0];
        const matches: typeof actions.additionalItems = [];
        const state = { locked: false, settings: { favicons: true } };
        const host = { state, getItemsForUrl: () => [...matches] } as unknown as App;
        const summary = { title: "example.com", count: 1, favicon: faviconForUrl(origin) };
        assert.deepEqual(tabSuggestions(host, origin, actions), { summary, items: [entry], actions: actions.rows });
        matches.push(entry);
        assert.deepEqual(tabSuggestions(host, origin, actions)?.items, [entry]);
        assert.deepEqual(tabSuggestions(host, origin), { summary, items: [entry], actions: undefined });
        matches.push({ ...entry, item: new VaultItem({ id: "other" }) });
        assert.equal(tabSuggestions(host, origin, actions)?.summary.count, 2);
        state.locked = true;
        assert.equal(tabSuggestions(host, origin, actions), undefined);
        state.locked = false;
        state.settings.favicons = false;
        const other = tabSuggestions(host, "https://other.example:8443", actions)!;
        assert.deepEqual(other.items, matches);
        assert.equal(other.actions, undefined);
        assert.deepEqual(other.summary, { title: "other.example:8443", count: 2, favicon: undefined });
        matches.length = 0;
        state.settings.favicons = true;
        const empty = tabSuggestions(host, "https://other.example", actions)!;
        assert.deepEqual(empty.items, []);
        assert.equal(empty.summary.favicon, undefined);
        assert.equal(tabSuggestions(host, undefined, actions), undefined);
        entry.vault.items.update(new VaultItem({ id: item.id, updated: new Date(item.updated.getTime() + 1) }));
        assert.deepEqual(tabSuggestions(host, origin, actions)?.items, []);
    });

    it("allows only browser-local icons on a tab with no stored matches", () => {
        const state = { locked: false, settings: { favicons: true } };
        const host = { state, getItemsForUrl: () => [] } as unknown as App;
        const icon = "data:image/png;base64,AAAA";
        assert.equal(tabIcon(origin, icon), icon);
        const cache = tabIcon(origin, undefined, "chrome-extension://example/_favicon/");
        assert.equal(cache, "chrome-extension://example/_favicon/?pageUrl=https%3A%2F%2Fexample.com%2F&size=32");
        for (const raw of ["https://example.com/image", "data:image/svg+xml;base64,AAAA", "file:///icon"]) {
            assert.equal(tabIcon(origin, raw), undefined);
        }
        const empty = tabSuggestions(host, origin, undefined, icon)!;
        assert.deepEqual(empty.summary, { title: "example.com", count: 0, favicon: icon });
        assert.deepEqual(empty.items, []);
        assert.equal(empty.actions, undefined);
        state.settings.favicons = false;
        assert.equal(tabSuggestions(host, origin, undefined, icon)?.summary.favicon, undefined);
    });

    it("keeps only the active web origin in memory and drops legacy tab data from app state", () => {
        setActiveTab("https://www.example.com:9443/path?private=true#fragment");
        assert.equal(activeTabOrigin, "https://www.example.com:9443");
        setActiveTab("https://");
        assert.equal(activeTabOrigin, undefined);
        setActiveTab("chrome://settings");
        assert.equal(activeTabOrigin, undefined);
        setActiveTab("http://localhost:3219/");
        assert.equal(activeTabOrigin, "http://localhost:3219");
        setActiveTab(undefined);
        assert.equal(activeTabOrigin, undefined);

        const saved = new AppState().toRaw();
        saved.context = { browser: { url: origin } };
        assert(!("context" in new AppState().fromRaw(saved).toRaw()));
    });

    it("clears mouse previews before an action and on removal, ignoring untrusted hover", () => {
        const calls: string[] = [];
        const action = {
            id: "x",
            label: "Fill",
            run: () => calls.push("run"),
            highlight: (source?: string) => {
                calls.push(source || "list");
                return () => calls.push("clear");
            },
        };
        const button = { isConnected: true };
        const hover = (isTrusted: boolean) =>
            ({ isTrusted, pointerType: "mouse", currentTarget: button } as unknown as PointerEvent);
        let visible = true;
        let controller!: ReactiveController;
        const preview = new ActionPreviewController(
            { addController: (value) => (controller = value) },
            () => visible,
            "detail"
        );
        preview.start(hover(false), action);
        preview.start(hover(true), action);
        preview.run({ stopPropagation() {} } as MouseEvent, action);
        preview.start(hover(true), action);
        button.isConnected = false;
        controller.hostUpdated!();
        assert.deepEqual(calls, ["detail", "clear", "run", "detail", "clear"]);

        calls.length = 0;
        button.isConnected = true;
        preview.start(hover(true), action);
        controller.hostUpdated!();
        assert.deepEqual(calls, ["detail"]);
        visible = false;
        controller.hostUpdated!();
        preview.start(hover(true), action);
        visible = true;
        preview.start(hover(true), action);
        controller.hostDisconnected!();
        controller.hostDisconnected!();
        assert.deepEqual(calls, ["detail", "clear", "detail", "clear"]);
    });

    it("only accepts detail actions on the exact read-only item route", () => {
        const matches = { host: "true" };
        assert(canAutofill("items", matches));
        assert(!canAutofill("items", {}));
        assert(!canAutofill("items", { ...matches, search: "login" }));
        assert(canAutofill("items/one", {}, "one"));
        assert(canAutofill("items/one", { search: "login" }, "one"));
        assert(!canAutofill("items/one", matches));
        for (const path of ["items", "items/two", "items/one/edit", "items/one/new", "unlock", "settings"]) {
            assert(!canAutofill(path, matches, "one"));
        }
    });

    it("binds copied detail fields, login, passkey and previews to the worker's original choices", () => {
        const { app, item, data } = fixture();
        const calls: unknown[] = [];
        item.passkeys = [Object.assign(new Passkey(), { userName: "alex" })];
        const key = { ...data.bindings[0], id: "key", action: "passkey" as const, passkeyName: "alex" };
        const actions = listActions(
            app,
            { ...data, bindings: [...data.bindings, key] },
            (_, id, detail) => calls.push([id, detail]),
            (role, detail) => {
                calls.push([role, detail]);
                return () => calls.push("clear");
            }
        );
        const fields = item.fields.map((field) => new Field({ ...field }));
        const displayed = { id: item.id, updated: item.updated.getTime() };
        const row = detailActions(actions.rows, item, displayed, fields)!;
        assert.equal(row.suggested, item);
        assert.equal(row.fields.size, 3);
        assert(!row.fields.has(fields[0]));
        row.fields.get(fields[3])!.highlight!("detail")();
        for (const action of [row.passkeys[0], row.login!, ...fields.slice(1).map((field) => row.fields.get(field)!)])
            action.run({} as MouseEvent, "detail");
        assert.deepEqual(calls, [
            ["password", "one"],
            "clear",
            ["key", "one"],
            ["pair", "one"],
            ["handle", "one"],
            ["email", "one"],
            ["pw", "one"],
        ]);
        const single = listActions(app, { ...data, action: "username" }, () => {});
        assert.equal(detailActions(single.rows, item, displayed, fields)?.suggested, fields[1]);
        assert.equal(single.rows.get(item)?.suggested, item.fields[1]);
    });

    it("withholds detail actions on stale, edited or reordered copies and after session teardown", () => {
        const { app, item, data } = fixture();
        const actions = listActions(app, data, () => assert.fail("stale choice"));
        const fields = item.fields.map((field) => new Field({ ...field }));
        const displayed = { id: item.id, updated: item.updated.getTime() };
        assert.equal(detailActions(undefined, item, displayed, fields), undefined);
        assert.equal(detailActions(actions.rows, item, undefined, fields), undefined);
        assert.equal(detailActions(actions.rows, item, { ...displayed, id: "two" }, fields), undefined);
        assert.equal(detailActions(actions.rows, item, { ...displayed, updated: 0 }, fields), undefined);
        assert.equal(detailActions(actions.rows, item, displayed, fields.slice(1)), undefined);
        assert.equal(detailActions(actions.rows, item, displayed, [...fields].reverse()), undefined);
        fields[1].value = "changed";
        assert.equal(detailActions(actions.rows, item, displayed, fields), undefined);
        app.getVault = () => undefined;
        actions.rows.get(item)!.login!.run({} as MouseEvent, "detail");
    });

    it("tracks the sidebar detail drawer separately from the full login suggestion", () => {
        const { app, item, data } = fixture();
        const fields = item.fields.map((field) => new Field({ ...field }));
        const displayed = { id: item.id, updated: item.updated.getTime() };
        const fail = () => assert.fail("Focus must never trigger a fill");
        const detail = (focused?: "username" | "password", pageFocused = true) => {
            const suggestions = { ...data, focused, bindings: [...data.bindings].reverse() };
            const actions = listActions(app, suggestions, fail, undefined, pageFocused);
            return detailActions(actions.rows, item, displayed, fields)!;
        };
        assert.equal(detail("username").focusedField, fields[1]);
        const password = detail("password");
        assert.equal(password.focusedField, fields[3]);
        assert.equal(password.suggested, item);
        assert.equal(detail().focusedField, undefined);
        const blurred = detail("password", false);
        assert.equal(blurred.focusedField, undefined);
        assert.ok(blurred.fields.has(fields[3]));
    });

    it("expands compatible single-step fields but leaves manual text choices to the user", () => {
        const { app, item, data } = fixture();
        const fail = () => assert.fail("Focus must never trigger a fill");
        const email = listActions(app, { ...data, action: "email" }, fail);
        assert.equal(email.rows.get(item)?.focusedField, item.fields[2]);
        const binding = data.bindings[1];
        item.fields[1].type = FieldType.Text;
        const text = listActions(app, { ...data, action: "username", bindings: [binding] }, fail);
        assert.ok(text.rows.get(item)?.fields.has(item.fields[1]));
        assert.equal(text.rows.get(item)?.focusedField, undefined);
        item.fields[1].type = FieldType.Totp;
        const code = listActions(
            app,
            {
                ...data,
                action: "totp",
                focused: "totp",
                bindings: [{ ...binding, action: "totp" }],
            },
            fail
        );
        assert.equal(code.rows.get(item)?.focusedField, item.fields[1]);
    });

    it("binds the Harbor login and individual fields even when the username has focus", () => {
        const previous = process.env.PL_EXTENSION_HARBOR;
        const { app, item, data } = fixture();
        const fail = () => assert.fail("Listing actions must not trigger a fill");
        data.origin = item.fields[0].value = "http://localhost:3219";
        try {
            process.env.PL_EXTENSION_HARBOR = "0";
            assert.equal(listActions(app, data, fail).rows.size, 0);
            process.env.PL_EXTENSION_HARBOR = "1";
            const row = listActions(app, data, fail).rows.get(item)!;
            assert.equal(row.suggested, item);
            assert.ok(row.login);
            assert.deepEqual([...row.fields.keys()], [item.fields[1], item.fields[3]]);
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_HARBOR;
            else process.env.PL_EXTENSION_HARBOR = previous;
        }
    });

    it("suggests the full login from either input while keeping individual choices", () => {
        const { app, item, data } = fixture();
        const calls: string[] = [];
        const row = listActions(app, data, (_, id) => calls.push(id)).rows.get(item)!;
        assert.equal(row.suggested, item);
        assert.equal(row.fields.size, 3);
        assert.ok(row.login);
        assert.equal(row.passkeys.length, 0);
        assert.equal(listActions(app, { ...data, focused: "password" }, () => {}).rows.get(item)?.suggested, item);
        const reversed = { ...data, bindings: [...data.bindings].reverse() };
        assert.equal(listActions(app, reversed, () => {}).rows.get(item)?.suggested, item);
        const partial = { ...data, bindings: data.bindings.slice(1) };
        assert.equal(listActions(app, partial, () => {}).rows.get(item)?.suggested, item.fields[1]);
        assert.equal(listActions(app, { ...data, focused: undefined }, () => {}).rows.get(item)?.suggested, undefined);
        assert.deepEqual(calls, []);
        row.fields.get(item.fields[2])!.run({} as MouseEvent);
        row.login!.run({} as MouseEvent);
        assert.deepEqual(calls, ["email", "pair"]);
    });

    it("keeps all deliberate choices available when the page loses keyboard focus", () => {
        const { app, item, data } = fixture();
        const calls: string[] = [];
        const row = listActions(app, data, (_, id) => calls.push(id), undefined, false).rows.get(item)!;
        assert.equal(row.suggested, undefined);
        assert.equal(row.fields.size, 3);
        row.login!.run({} as MouseEvent);
        assert.deepEqual(calls, ["pair"]);
        const single = listActions(app, { ...data, action: "username" }, () => {}, undefined, false);
        assert.equal(single.rows.get(item)?.suggested, undefined);
    });

    it("only previews explicitly hovered field roles, without choosing an account", () => {
        const { app, item, data } = fixture();
        const fail = () => assert.fail("hover must not select a login");
        const roles: string[] = [];
        const disabled = listActions(app, data, fail).rows.get(item)!;
        assert.equal(disabled.fields.get(item.fields[1])!.highlight, undefined);
        assert.equal(disabled.login!.highlight, undefined);
        const row = listActions(app, data, fail, (role) => {
            roles.push(role);
            return () => roles.push("clear");
        }).rows.get(item)!;
        assert.deepEqual(roles, []);
        row.login!.highlight!()();
        for (const index of [1, 2, 3]) row.fields.get(item.fields[index])!.highlight!()();
        assert.deepEqual(roles, ["login", "clear", "username", "clear", "username", "clear", "password", "clear"]);
    });

    it("prefers a populated username and falls back to email for suggestions, pairs and password labels", () => {
        const { app, item, data } = fixture();
        const [, username, email] = item.fields;
        const row = () => listActions(app, { ...data, action: "username" }, () => {}).rows.get(item)!;
        for (const preferred of [username, email]) {
            assert.equal(row().suggested, preferred);
            assert.ok(row().fields.has(email));
            const options = loginOptions(item, origin, "login");
            assert.equal(options.find((o) => o.action === "login")?.username, preferred);
            assert.equal(options.find((o) => o.action === "password")?.username, preferred);
            username.value = "";
        }
        const roles: string[] = [];
        const emailStep = listActions(
            app,
            { ...data, action: "email" },
            () => {},
            (role) => {
                roles.push(role);
                return () => {};
            }
        ).rows.get(item)!;
        assert.equal(emailStep.suggested, email);
        assert.equal(emailStep.login, undefined);
        assert.equal(emailStep.fields.size, 1);
        emailStep.fields.get(email)!.highlight!()();
        assert.deepEqual(roles, ["username"]);
    });

    it("never enables fields for related hosts, other vaults or stale item versions", () => {
        const { app, item, data } = fixture();
        const fail = () => assert.fail("stale choice");
        assert.equal(listActions(app, { ...data, origin: "https://www.example.com" }, fail).rows.size, 0);
        const row = listActions(app, data, fail).rows.get(item)!;
        for (const patch of [{ itemId: "two" }, { updated: 0 }, { vaultId: "other" }]) {
            const bindings = data.bindings.map((ref) => ({ ...ref, ...patch }));
            assert.equal(listActions(app, { ...data, bindings }, fail).rows.size, 0);
        }
        item.updated = new Date(0);
        row.login!.run({} as MouseEvent);
    });
});

describe("authenticator setup", () => {
    const origin = "https://example.com";
    const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const uri = "otpauth://totp/Harbor%3ADemo?secret=" + key + "&issuer=Harbor";

    it("detects setup graphics, links and marked manual keys without reading their content", () => {
        const { window } = new JSDOM(
            '<div><p>Scan with your authenticator app</p><canvas></canvas></div><img alt="Pay by QR"><svg aria-label="TOTP QR"></svg><a href="' +
                uri +
                '"></a><code id="setup-key"></code><input autocomplete="one-time-code">'
        );
        try {
            const elements = Array.from(window.document.querySelectorAll<HTMLElement>("canvas,img,svg,a,code,input"));
            for (const el of elements) {
                el.getBoundingClientRect = () => ({ width: 155, height: 155 } as DOMRect);
                Object.defineProperty(el, "textContent", {
                    get() {
                        throw Error("unexpected key read");
                    },
                });
            }
            assert.deepEqual(elements.map(setupCandidate), [true, false, true, true, true, false]);
        } finally {
            window.close();
        }
    });

    it("offers only editable matches, rechecks revisions and never replaces or duplicates codes", async () => {
        const make = (name: string, host = origin) =>
            new VaultItem({
                id: name,
                name,
                fields: [
                    new Field({ type: FieldType.Url, value: host }),
                    new Field({ type: FieldType.Username, value: name }),
                ],
            });
        const item = make("Demo");
        const old = new Field({ type: FieldType.Totp, value: "JBSWY3DPEHPK3PXP" });
        item.fields.push(old);
        const vault = Object.assign(new Vault(), { id: "personal", name: "My Vault" });
        vault.items.update(make("Other"), make("Different site", origin + ".test"), item);
        let editable = true,
            writes = 0;
        const app = {
            account: { mainVault: vault },
            vaults: [vault],
            isEditable: () => editable,
            getAccountFeatures: () => ({ totpField: {} }),
            getItem: () => ({ item, vault }),
            updateItem: (_: VaultItem, { fields }: { fields: Field[] }) => {
                item.fields = fields;
                writes++;
            },
        } as unknown as App;
        const choices = destinations(app, origin, "Demo");
        assert.equal(choices[0].name, "Demo");
        assert.equal(choices[0].description, "Demo · My Vault");
        assert.deepEqual(
            choices.map((c) => c.itemId),
            ["Demo", "Other", undefined]
        );
        editable = false;
        assert.equal(await saveSetup(app, origin, key, choices[0]), false);
        editable = true;
        assert.equal(await saveSetup(app, origin, key, { ...choices[0], updated: 0 }), false);
        assert.deepEqual(await saveSetup(app, origin, key, choices[0]), {
            itemId: item.id,
            index: 3,
            updated: item.updated.getTime(),
        });
        assert.deepEqual(await saveSetup(app, origin, key, choices[0]), {
            itemId: item.id,
            index: 3,
            updated: item.updated.getTime(),
        });
        assert.equal(writes, 1);
        assert.equal(item.fields[2], old);
        assert.equal(item.fields[3].value, key);
    });

    it("validates the name in Create New Item and keeps the approved site and vault", async () => {
        const vault = Object.assign(new Vault(), { id: "personal", name: "My Vault" });
        const app = {
            account: { mainVault: vault },
            vaults: [vault],
            isEditable: () => true,
            getAccountFeatures: () => ({ totpField: {} }),
            getItem: (id: string) => ({ item: vault.items.get(id), vault }),
            createItem: (options: { name: string; fields: Field[]; vault: { id: string } }) => {
                assert.equal(options.vault.id, vault.id);
                const item = new VaultItem({ id: "new", name: options.name, fields: options.fields });
                vault.items.update(item);
                return item;
            },
        } as unknown as App;
        const [create] = destinations(app, origin, "");
        assert.equal(create.name, "example.com");
        assert.equal(await saveSetup(app, origin, key, create, "   "), false);
        assert.equal(vault.items.size, 0);
        assert.ok(await saveSetup(app, origin, key, create, "  Work  "));
        const saved = vault.items.get("new")!;
        assert.equal(saved.name, "Work");
        assert.equal(saved.fields[0].value, origin);
        assert.equal(saved.fields[1].value, key);
    });
});

describe("autofill document", () => {
    loginDocument();
    function shortcutFixture() {
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        document.body.innerHTML =
            '<form method="post"><input autocomplete="username"><input type="password"><button type="submit">Sign in</button></form>';
        const [user, password] = Array.from(document.querySelectorAll("input"));
        const submit = document.querySelector("button")!;
        submit.getBoundingClientRect = () => ({ top: 80, left: 0, width: 150, height: 32 } as DOMRect);
        document.elementFromPoint = (_, y) => (y >= 80 ? submit : y >= 40 ? password : user);
        user.focus();
        const target = new ShortcutTarget();
        const requests: string[] = [];
        const chosen: HTMLInputElement[] = [];
        let result!: (value: string) => void;
        let token = "";
        const press = (overrides = {}, enabled = true, picker?: Parameters<ShortcutTarget["keydown"]>[3]) => {
            let prevented = false;
            target.keydown(
                {
                    key: "Enter",
                    altKey: true,
                    shiftKey: false,
                    cancelable: true,
                    isTrusted: true,
                    getModifierState: () => false,
                    composedPath: () => [document.activeElement],
                    preventDefault: () => {
                        prevented = true;
                    },
                    stopImmediatePropagation: () => {},
                    ...overrides,
                } as unknown as KeyboardEvent,
                !enabled
                    ? undefined
                    : (reference, action) => {
                          token = reference;
                          requests.push(action);
                          return new Promise((resolve) => {
                              result = resolve;
                          });
                      },
                (field) => chosen.push(field),
                picker
            );
            return prevented;
        };
        return {
            user,
            password,
            submit,
            requests,
            chosen,
            press,
            claim: () => target.claim(token),
            finish: (value: string) => result(value),
        };
    }

    it("leaves both shortcuts untouched for multiple logins without an inline picker", () => {
        const { press, requests, chosen } = shortcutFixture();
        assert.equal(press({}, false), false);
        assert.equal(press({ shiftKey: true }, false), false);
        assert.deepEqual(requests, []);
        assert.deepEqual(chosen, []);
    });

    it("routes trusted, non-repeating shortcuts to the displayed picker instead of looking up an account", () => {
        const { press, requests, chosen, user, submit } = shortcutFixture();
        const keys: string[] = [];
        const picker = (input: HTMLInputElement, key: string) => {
            assert.equal(input, user);
            keys.push(key);
        };
        assert.equal(press({ isTrusted: false }, false, picker), false);
        assert.equal(press({ ctrlKey: true }, false, picker), false);
        assert.ok(press({}, false, picker));
        assert.ok(press({ repeat: true }, false, picker));
        assert.ok(press({ shiftKey: true }, true, picker));
        assert.deepEqual(keys, ["field", "login"]);
        assert.deepEqual(requests, []);
        assert.deepEqual(chosen, []);
        submit.focus();
        assert.ok(press({ repeat: true, altKey: false }, false));
    });

    it("advances from the username to the password and then the submit control without submitting", () => {
        const { user, password, submit, requests, press, claim } = shortcutFixture();
        let submitted = false;
        user.form!.onsubmit = () => {
            submitted = true;
            return false;
        };
        assert.ok(press());
        assert.equal(claim()!.write({ username: "test" }, "username"), "filled");
        assert.equal(claim(), undefined);
        assert.equal(document.activeElement, password);
        assert.equal(password.value, "");
        assert.ok(press());
        assert.equal(claim()!.write({ password: "example" }, "password"), "filled");
        assert.equal(document.activeElement, submit);
        assert.ok(press({ repeat: true, altKey: false }), "holding Enter cannot submit after focus advances");
        assert.equal(press({ altKey: false }), false, "a fresh Enter works normally");
        assert.deepEqual(requests, ["username", "password"]);
        assert.equal(submitted, false);
        assert.equal(user.value, "test");
    });

    it("requires a trusted Alt+Enter chord and keeps a whole login distinct from an individual field", () => {
        const { user, password, requests, press, claim } = shortcutFixture();
        for (const other of [
            { key: "Tab" },
            { isTrusted: false },
            { ctrlKey: true },
            { metaKey: true },
            { altKey: false },
            { isComposing: true },
            { repeat: true },
            { getModifierState: () => true },
        ])
            assert.equal(press(other), false);
        assert.deepEqual(requests, []);
        press();
        assert.equal(claim()!.write({ username: "u", password: "p" }), "changed");
        press({ shiftKey: true });
        assert.equal(claim()!.write({ username: "u", password: "p" }), "filled");
        assert.deepEqual([user.value, password.value], ["u", "p"]);
        press();
        press({ shiftKey: true });
        assert.deepEqual(requests, ["username", "login"]);
    });

    it("abandons a shortcut if focus, input, form or selection changes while the worker is looking up the item", async () => {
        for (const reason of ["blur", "edit", "replacement", "escape", "choose"]) {
            const { user, password, press, claim, finish, chosen } = shortcutFixture();
            press();
            const target = claim()!;
            if (reason === "blur") password.focus();
            if (reason === "edit") user.value = "typed";
            if (reason === "replacement") password.replaceWith(password.cloneNode());
            if (reason === "escape") window.dispatchEvent(new Event("keydown"));
            if (reason === "choose") {
                finish("choose");
                await Promise.resolve();
                assert.deepEqual(chosen, [user]);
            } else assert.equal(target.write({ username: "u" }, "username"), "changed", reason);
            assert.equal(user.value, reason === "edit" ? "typed" : "");
            assert.equal(password.value, "");
        }
    });

    it("enables manual text only on the recognized, focused POST username", () => {
        document.body.innerHTML = '<form method="post"><input autocomplete="username"><input type="password"></form>';
        const [name, password] = Array.from(document.querySelectorAll("input"));
        name.focus();
        const targets = detectLogin()!;
        assert.equal(focusedRole(targets), "username");
        assert.ok(allowsText(targets));
        password.focus();
        assert.equal(allowsText(targets), false);
        name.focus();
        name.form!.removeAttribute("method");
        assert.equal(allowsText(targets), false);
    });

    it("previews either field or the full pair before focus without suggesting a field", () => {
        document.body.innerHTML = '<form method="post"><input autocomplete="username"><input type="password"></form>';
        const [name, password] = Array.from(document.querySelectorAll("input"));
        const outlined = new Set<HTMLInputElement>();
        for (const input of [name, password]) {
            input.animate = () => {
                outlined.add(input);
                return { cancel: () => outlined.delete(input) } as unknown as Animation;
            };
        }
        const { target, messages, preview, disconnect } = observeSidebar();
        const { token } = messages[0];
        assert.deepEqual(messages, [{ token, action: "login" }]);
        preview({ token, role: "password" });
        assert.deepEqual([...outlined], [password]);
        preview({ token, role: "username" });
        assert.deepEqual([...outlined], [name]);
        preview({ token, role: "totp" });
        assert.equal(outlined.size, 0);
        preview({ token, role: "login" });
        assert.deepEqual([...outlined], [name, password]);
        assert.equal(document.activeElement, document.body);
        const choice = target.claim(token)!;
        assert.equal(outlined.size, 0);
        assert.equal(target.claim(token), undefined);
        assert.equal(choice.write({ username: "test", password: "example" }), "filled");
        assert.deepEqual([name.value, password.value], ["test", "example"]);
        disconnect();
    });

    it("fills just the chosen field before focus and checks both original controls", () => {
        for (const role of ["username", "password"] as const) {
            for (const stale of [false, true]) {
                document.body.innerHTML =
                    '<form method="post"><input autocomplete="username"><input type="password"></form>';
                const [name, password] = Array.from(document.querySelectorAll("input"));
                const other = role === "username" ? password : name;
                other.value = "original";
                const { target, messages, disconnect } = observeSidebar();
                assert.equal(messages[0].allowText, undefined);
                const choice = target.claim(messages[0].token)!;
                if (stale) other.value = "changed";
                assert.equal(choice.write({ [role]: "selected" }, role), stale ? "changed" : "filled");
                assert.equal(other.value, stale ? "changed" : "original");
                assert.equal((role === "username" ? name : password).value, stale ? "" : "selected");
                assert.equal(document.activeElement, document.body);
                disconnect();
            }
        }
    });

    it("offers a single compatible step before focus without relaxing email or target validation", () => {
        for (const [markup, action, role, value] of [
            ['type="password" autocomplete="current-password"', "password", "password", "secret"],
            ['autocomplete="username"', "username", "username", "name"],
            ['type="email" autocomplete="username"', "email", "username", "test@example.com"],
            ['autocomplete="one-time-code"', "totp", "totp", "123456"],
        ] as const) {
            document.body.innerHTML = `<form><input ${markup}></form>`;
            const input = document.querySelector("input")!;
            const { messages, target, disconnect } = observeSidebar();
            const { token } = messages[0];
            assert.deepEqual(messages, [{ token, action }]);
            const choice = target.claim(token)!;
            if (action === "email") assert.equal(choice.write({ username: "invalid" }), "changed");
            assert.equal(choice.write({ [role]: value }), "filled");
            assert.equal(input.value, value);
            disconnect();
            const stale = observeSidebar();
            input.replaceWith(input.cloneNode());
            assert.equal(stale.target.claim(stale.messages[0].token), undefined);
            stale.disconnect();
        }
    });

    it("requires focus to disambiguate forms and rejects stale targets", () => {
        const pair = '<form><input autocomplete="username"><input type="password"></form>';
        document.body.innerHTML = pair + pair;
        const ambiguous = observeSidebar();
        assert.deepEqual(ambiguous.messages, [null]);
        ambiguous.disconnect();
        const inputs = document.querySelectorAll("input");
        inputs[2].focus();
        const selected = observeSidebar();
        assert.equal(selected.messages[0].focused, "username");
        assert.equal(
            selected.target.claim(selected.messages[0].token)!.write({ password: "example" }, "password"),
            "filled"
        );
        assert.equal(inputs[1].value, "");
        assert.equal(inputs[3].value, "example");
        selected.disconnect();
        for (const reason of ["replacement", "ambiguity", "focus", "values"]) {
            document.body.innerHTML = pair;
            const { messages, target, disconnect } = observeSidebar();
            const { token } = messages[0];
            const name = document.querySelector("input")!;
            if (reason === "replacement") name.replaceWith(name.cloneNode());
            if (reason === "ambiguity") document.body.insertAdjacentHTML("beforeend", pair);
            if (reason === "focus") name.focus();
            if (reason === "values") {
                name.value = "changed";
                assert.equal(target.claim(token)!.write({ username: "test", password: "example" }), "changed");
            } else assert.equal(target.claim(token), undefined, reason);
            assert.equal(document.querySelector<HTMLInputElement>('input[type="password"]')!.value, "");
            disconnect();
        }
    });

    it("tracks a late login dialog, focus and blur, and stops watching on disconnect", async () => {
        document.body.innerHTML = "";
        const { messages, target, disconnect } = observeSidebar();
        assert.deepEqual([...messages], [null]);
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
        await new Promise((resolve) => setTimeout(resolve, 140));
        const login = messages[messages.length - 1];
        assert.equal(login.action, "login");
        const name = document.querySelector("input")!;
        name.focus();
        assert.equal(target.claim(login.token), undefined);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.equal(messages[messages.length - 1].focused, "username");
        name.blur();
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.deepEqual(Object.keys(messages[messages.length - 1]).sort(), ["action", "token"]);
        const count = messages.length;
        disconnect();
        document.body.innerHTML = "";
        await new Promise((resolve) => setTimeout(resolve, 140));
        assert.equal(messages.length, count);
    });

    it("rechecks an animated login after it becomes visible without a DOM mutation", async () => {
        document.body.innerHTML = '<div><input type="email" autocomplete="username"></div>';
        const user = document.querySelector("input")!;
        const panel = user.parentElement!;
        const hit = document.elementFromPoint;
        document.elementFromPoint = () => panel;
        const { messages, disconnect } = observeSidebar();
        assert.deepEqual([...messages], [null]);
        document.elementFromPoint = hit;
        panel.dispatchEvent(new Event("animationend"));
        await new Promise((resolve) => setTimeout(resolve, 140));
        assert.equal(messages[1].action, "email");
        disconnect();
        document.elementFromPoint = () => panel;
        user.dispatchEvent(new Event("transitionend"));
        await new Promise((resolve) => setTimeout(resolve, 140));
        assert.equal(messages.length, 2);
    });

    it("refreshes sidebar suggestions when a password step expands without a focus change", async () => {
        document.body.innerHTML =
            '<form><input autocomplete="username"><input type="password" style="display:none"></form>';
        const [user, password] = Array.from(document.querySelectorAll("input"));
        user.focus();
        const { messages, target, disconnect } = observeSidebar();
        const first = messages[0];
        assert.equal(first.action, "username");
        user.classList.add("focused");
        await new Promise((resolve) => setTimeout(resolve, 140));
        assert.equal(messages.length, 1);
        password.style.display = "block";
        await new Promise((resolve) => setTimeout(resolve, 140));
        assert.equal(messages[messages.length - 1].action, "login");
        assert.equal(target.claim(first.token), undefined);
        disconnect();
    });
    it("keeps the pending passkey available after Fill Login and invalidates the old sidebar choice", async () => {
        const { user, password } = shortcutFixture();
        user.autocomplete = "username webauthn";
        const request = { operation: "get" as const, challenge: "AQID", allowCredentials: [] };
        const target = new SidebarTarget();
        target.setRequest(request);
        const { messages, disconnect } = observeSidebar(target);
        try {
            const first = messages[0];
            assert.deepEqual(first.request, request);
            assert.equal(target.claim(first.token)!.write({ username: "test", password: "example" }), "filled");
            assert.equal(target.claim(first.token), undefined);
            await new Promise((resolve) => setTimeout(resolve, 200));
            const refreshed = messages[messages.length - 1];
            assert.notEqual(refreshed.token, first.token);
            assert.deepEqual(refreshed.request, request);
            assert.deepEqual([user.value, password.value], ["test", "example"]);
        } finally {
            disconnect();
        }
    });

    it("revokes sidebar choices when the conditional request changes or disappears", async () => {
        const { user, password } = shortcutFixture();
        user.autocomplete = "username webauthn";
        const { target, messages, disconnect } = observeSidebar();
        const request = { operation: "get" as const, challenge: "AQID", allowCredentials: [] };
        const latest = () => messages[messages.length - 1];
        assert.equal(latest().request, undefined);
        target.setRequest(request);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.deepEqual(latest().request, request);
        const first = latest().token;
        target.setRequest({ ...request });
        assert.equal(target.claim(first), undefined);
        await new Promise((resolve) => setTimeout(resolve, 45));
        const second = latest().token;
        assert.notEqual(first, second);
        target.setRequest();
        assert.equal(target.claim(second), undefined);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.equal(latest().request, undefined);
        password.value = "already entered";
        target.setRequest(request);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.deepEqual(latest().request, request);
        user.autocomplete = "username";
        target.setRequest(request);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.equal(latest().request, undefined);
        disconnect();
    });

    it("requests focus once for the original field only after a successful sidebar launch", async () => {
        for (const reason of ["opened", "popup", "changed", "replaced", "interrupted", "navigated"]) {
            document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
            const [user, password] = Array.from(document.querySelectorAll("input"));
            user.focus();
            let attempts = 0;
            document.hasFocus = () => false;
            window.focus = () => {
                attempts++;
            };
            const sidebar = new SidebarTarget();
            sidebar.restoreAfterOpen(user, detectLogin(user)!, Promise.resolve(reason === "popup" ? true : "sidebar"));
            await Promise.resolve();
            assert.equal(attempts, 0, "wait for the unlocked panel");
            if (reason === "changed") password.focus();
            if (reason === "replaced") password.replaceWith(password.cloneNode());
            if (reason === "interrupted") window.dispatchEvent(new Event("pointerdown"));
            if (reason === "navigated") window.history.pushState({}, "", "/other");
            const { disconnect, messages } = observeSidebar(sidebar);
            assert.equal(
                messages.filter((message) => message?.type === "showSuggestions").length,
                reason === "opened" ? 1 : 0,
                reason
            );
            disconnect();
            observeSidebar(sidebar).disconnect();
            assert.equal(attempts, reason === "opened" ? 1 : 0, reason);
            assert.deepEqual([user.value, password.value], ["", ""]);
        }
    });

    it("routes explicit create, browse and item detail requests to the unlocked sidebar without taking focus back", async () => {
        for (const destination of ["createItem", "browseItems", { itemToken: "a".repeat(36) }] as const) {
            document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
            const field = document.querySelector("input")!;
            field.focus();
            document.hasFocus = () => false;
            window.focus = () => assert.fail("leave focus in the sidebar");
            const sidebar = new SidebarTarget();
            sidebar.restoreAfterOpen(field, detectLogin(field)!, Promise.resolve("sidebar"), destination);
            await Promise.resolve();
            const { disconnect, messages } = observeSidebar(sidebar);
            assert.deepEqual(
                messages.filter((message) => message?.type),
                [{ type: destination }]
            );
            disconnect();
        }
    });

    it("requests suggestions in an open sidebar only on an explicit launch, even if the page keeps focus", async () => {
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
        const [user, password] = Array.from(document.querySelectorAll("input"));
        user.focus();
        const { target, messages, disconnect } = observeSidebar();
        const requests = () => messages.filter((message) => message?.type === "showSuggestions");
        password.focus();
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.deepEqual(requests(), []);
        assert.equal(document.hasFocus(), true);
        window.requestAnimationFrame = (fn) => {
            fn(0);
            return 1;
        };
        target.restoreAfterOpen(password, detectLogin(password)!, Promise.resolve("sidebar"));
        await Promise.resolve();
        assert.deepEqual(requests(), [{ type: "showSuggestions" }]);
        assert.equal(document.activeElement, password);
        assert.equal(target.claim(messages[1].token)?.valid(), true);
        disconnect();
    });

    it("clears the automatic suggestion when the sidebar takes focus without invalidating the click", () => {
        document.body.innerHTML = '<form method="post"><input autocomplete="username"><input type="password"></form>';
        const name = document.querySelector("input")!;
        name.focus();
        let focused = false;
        document.hasFocus = () => focused;
        const { target, messages, disconnect } = observeSidebar();
        const { token } = messages[0];
        assert.deepEqual(messages[1], { token, pageFocused: false });
        focused = true;
        window.dispatchEvent(new Event("focus"));
        assert.deepEqual(messages[2], { token, pageFocused: true });
        focused = false;
        window.dispatchEvent(new Event("blur"));
        assert.deepEqual(messages[3], { token, pageFocused: false });
        assert.equal(document.activeElement, name);
        assert.equal(target.claim(token)?.valid(), true);
        disconnect();
        window.dispatchEvent(new Event("focus"));
        assert.equal(messages.length, 4);
    });

    it("keeps a sidebar click bound when Firefox sends focusout before window blur", async () => {
        document.body.innerHTML = '<form method="post"><input autocomplete="username"><input type="password"></form>';
        const name = document.querySelector("input")!;
        name.focus();
        let focused = true;
        document.hasFocus = () => focused;
        const { target, messages, disconnect } = observeSidebar();
        const { token } = messages[0];
        name.dispatchEvent(new Event("focusout", { bubbles: true }));
        focused = false;
        window.dispatchEvent(new Event("blur"));
        await new Promise((resolve) => setTimeout(resolve, 125));
        assert.deepEqual(messages.slice(1), [{ token, pageFocused: false }]);
        assert.equal(target.claim(token)?.valid(), true);
        disconnect();
    });

    it("observes only the focused field for sidebar suggestions and revokes existing references", async () => {
        document.body.innerHTML =
            '<form><input autocomplete="username"><input type="password"></form><input type="search">';
        const [name, password, other] = Array.from(document.querySelectorAll("input"));
        name.value = "private identifier";
        name.focus();
        const { target, messages, disconnect } = observeSidebar();
        assert.equal(target.connected, true);
        const [first] = messages;
        assert.deepEqual(Object.keys(first).sort(), ["action", "focused", "token"]);
        assert.equal(first.focused, "username");
        assert.equal(first.action, "login");
        assert.ok(!JSON.stringify(messages).includes(name.value));
        password.focus();
        assert.equal(target.claim(first.token), undefined);
        await new Promise((resolve) => setTimeout(resolve, 45));
        const latest = messages[messages.length - 1];
        assert.equal(latest.focused, "password");
        assert.notEqual(latest.token, first.token);
        const choice = target.claim(latest.token)!;
        assert.equal(choice.valid(), true);
        assert.equal(target.claim(latest.token), undefined, "a field reference is single use");
        other.focus();
        assert.equal(choice.valid(), false);
        await new Promise((resolve) => setTimeout(resolve, 45));
        assert.equal(messages[messages.length - 1], null);
        disconnect();
        assert.equal(target.connected, false);
    });

    it("outlines only the originally bound control and clears it on leave, focus change, selection and disconnect", () => {
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
        const [name, password] = Array.from(document.querySelectorAll("input"));
        name.focus();
        const effects: string[] = [];
        for (const input of [name, password]) {
            input.animate = () => {
                effects.push(input.type);
                return {
                    cancel: () => {
                        effects.push("clear");
                    },
                } as Animation;
            };
        }
        const { target, messages, disconnect, preview } = observeSidebar();
        const { token } = messages[0];
        preview({ token: "stale", role: "password" });
        preview({ token, role: "totp" });
        preview({ token, role: "constructor" });
        assert.deepEqual(effects, []);
        preview({ token, role: "password" });
        assert.equal(document.activeElement, name);
        assert.equal(password.value, "");
        assert.deepEqual(effects, ["password"]);
        preview({ token });
        preview({ token, role: "username" });
        assert.ok(target.claim(token));
        preview({ token, role: "username" });
        assert.deepEqual(effects, ["password", "clear", "text", "clear"]);
        disconnect();
        for (const reason of ["blur", "disconnect", "replace", "unsafe"]) {
            effects.length = 0;
            name.focus();
            const next = observeSidebar();
            const message = { token: next.messages[0].token, role: "password" };
            if (reason === "replace") password.replaceWith(password.cloneNode());
            if (reason === "unsafe") name.form!.action = "https://other.example";
            next.preview(message);
            if (reason === "blur") password.focus();
            next.disconnect();
            assert.deepEqual(effects, reason === "replace" || reason === "unsafe" ? [] : ["password", "clear"]);
            if (reason === "replace") name.nextElementSibling!.replaceWith(password);
        }
    });

    it("previews both login inputs together, clears both and never previews a partial or replaced pair", () => {
        document.body.innerHTML =
            '<form><input autocomplete="username"><input type="password"></form><form><input autocomplete="one-time-code"></form>';
        const [name, password, code] = Array.from(document.querySelectorAll("input"));
        const outlined = new Set<HTMLInputElement>();
        for (const input of [name, password, code]) {
            input.animate = () => {
                outlined.add(input);
                return {
                    cancel: () => {
                        outlined.delete(input);
                    },
                } as Animation;
            };
        }
        password.focus();
        const { messages, preview, disconnect } = observeSidebar();
        const { token } = messages[0];
        preview({ token, role: "login" });
        assert.deepEqual([...outlined], [name, password]);
        assert.equal(document.activeElement, password);
        assert.equal(name.value, "");
        assert.equal(password.value, "");
        preview({ token, role: "username" });
        assert.deepEqual([...outlined], [name]);
        preview({ token, role: "login" });
        preview({ token });
        assert.equal(outlined.size, 0);
        name.replaceWith(name.cloneNode());
        preview({ token, role: "login" });
        assert.equal(outlined.size, 0);
        disconnect();
        code.focus();
        const single = observeSidebar();
        single.preview({ token: single.messages[0].token, role: "login" });
        assert.equal(outlined.size, 0);
        single.disconnect();
    });

    it("withdraws sidebar consent on disconnect or a focus change between the two writes", () => {
        document.body.innerHTML =
            '<form><input autocomplete="username"><input type="password"></form><input type="search">';
        const [name, password, other] = Array.from(document.querySelectorAll("input"));
        name.focus();
        const first = observeSidebar();
        const reference = first.target.claim(first.messages[0].token)!;
        first.disconnect();
        assert.equal(reference.valid(), false);
        const { target, messages, disconnect } = observeSidebar();
        const choice = target.claim(messages[0].token)!;
        name.addEventListener("input", () => other.focus());
        assert.equal(choice.write({ username: "demo", password: "secret" }), "partial");
        assert.equal(password.value, "");
        disconnect();
    });

    it("reports single-step email and one-time code actions without input values", () => {
        document.body.innerHTML =
            '<form><input type="email" name="user" autocomplete="username"></form><form><input autocomplete="one-time-code"></form>';
        const [email, code] = Array.from(document.querySelectorAll("input"));
        for (const [field, action] of [
            [email, "email"],
            [code, "totp"],
        ] as const) {
            field.focus();
            const { messages, disconnect } = observeSidebar();
            assert.equal(messages[0].action, action);
            disconnect();
        }
    });
    it("fills one pair, never submits and stops if the username event replaces the password", () => {
        document.body.innerHTML = '<form><input type="email"><input type="password"></form>';
        const targets = detectLogin()!;
        let events = 0;
        document.addEventListener("input", () => events++);
        document.addEventListener("submit", () => assert.fail("submitted"));
        const values = { username: "test@example.com", password: "secret" };
        assert.equal(prepare(targets)!(values), "filled");
        assert.equal(events, 2);
        const stale = prepare(targets)!;
        targets.username!.value = "other";
        targets.password!.value = "";
        assert.equal(stale(values), "changed");
        assert.equal(targets.password!.value, "");
        targets.username!.value = "";
        targets.username!.addEventListener("input", () => targets.password!.replaceWith(targets.password!.cloneNode()));
        assert.equal(prepare(targets)!(values), "partial");
        assert.equal(targets.password!.value, "");
    });
    it("allows explicit field and login replacements without resubmitting or rewriting identical values", () => {
        document.body.innerHTML = '<form method="post"><input autocomplete="username"><input type="password"></form>';
        const [name, password] = Array.from(document.querySelectorAll("input"));
        name.value = "previous";
        password.value = "previous password";
        password.focus();
        const events: EventTarget[] = [];
        document.addEventListener("input", (event) => events.push(event.target!));
        document.addEventListener("submit", () => assert.fail("submitted"));
        const { messages, target, disconnect } = observeSidebar();
        assert.equal(messages[0].action, "login");
        assert.ok(!JSON.stringify(messages).includes("previous"));
        assert.equal(target.claim(messages[0].token)!.write({ password: "new" }, "password"), "filled");
        assert.equal(name.value, "previous");
        assert.equal(password.value, "new");
        disconnect();
        const choose = () => prepare(detectLogin()!, true)!;
        assert.equal(choose()({ username: "new user" }, "username"), "filled");
        assert.equal(name.value, "new user");
        assert.equal(password.value, "new");
        const values = { username: "different", password: "different password" };
        assert.equal(choose()(values), "filled");
        assert.equal(name.value, values.username);
        assert.equal(password.value, values.password);
        assert.equal(choose()(values), "filled");
        assert.deepEqual(events, [password, name, name, password]);
    });

    it("rejects stale replacements and never overwrites a password changed by the username event", () => {
        document.body.innerHTML = '<form><input value="old"><input type="password" value="old password"></form>';
        const [name, password] = Array.from(document.querySelectorAll("input"));
        const values = { username: "next", password: "next password" };
        const choose = () => prepare(detectLogin()!, true)!;
        const stale = choose();
        password.value = "edited";
        assert.equal(stale(values), "changed");
        assert.equal(stale({ username: "next" }, "username"), "changed");
        assert.equal(stale({ password: "next password" }, "password"), "changed");
        assert.equal(name.value, "old");
        assert.equal(password.value, "edited");
        name.addEventListener("input", () => (password.value = "page change"));
        assert.equal(choose()(values), "partial");
        assert.equal(password.value, "page change");
    });

    it("requires the original unedited sign-in step before delivering a passkey", () => {
        document.body.innerHTML = '<div role="form"><input type="email" autocomplete="username webauthn"></div>';
        const input = document.querySelector("input")!;
        const snapshot = prepare(detectLogin(input)!, true, input)!;
        assert.equal(snapshot.unchanged(), true);
        input.value = "another@example.test";
        assert.equal(snapshot.unchanged(), false);
        input.value = "";
        input.autocomplete = "username";
        assert.equal(snapshot.unchanged(), false);
        input.setAttribute("autocomplete", "username webauthn");
        input.replaceWith(input.cloneNode());
        assert.equal(snapshot.unchanged(), false);
    });

    it("allows a new selection on populated single-step fields", () => {
        for (const [markup, role, value] of [
            ['autocomplete="username"', "username", "new"],
            ['type="password" autocomplete="current-password"', "password", "secret"],
            ['autocomplete="one-time-code"', "totp", "123456"],
        ] as const) {
            document.body.innerHTML = `<form><input ${markup} value="old"></form>`;
            const input = document.querySelector("input")!;
            assert.equal(prepare(detectLogin()!, true)!({ [role]: value }), "filled");
            assert.equal(input.value, value);
        }
    });
    it("stops a full login if the picker loses approval during the username event", () => {
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
        const targets = detectLogin()!;
        let visible = true;
        const write = prepare(targets, true, targets.username, () => visible)!;
        targets.username!.addEventListener("input", () => (visible = false));
        assert.equal(write({ username: "demo", password: "secret" }), "partial");
        assert.equal(targets.username!.value, "demo");
        assert.equal(targets.password!.value, "");
    });
    it("requires explicit password-only approval and preserves the same username control and value", () => {
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>';
        const pair = detectLogin()!;
        const values = { password: "secret" };
        const before = prepare(pair, true)!;
        assert.equal(before(values), "changed");
        pair.username!.value = "typed";
        assert.equal(before(values, "password"), "changed");
        assert.equal(pair.password!.value, "");
        const write = prepare(pair, true)!;
        assert.equal(write({ ...values, username: "typed" }, "password"), "changed");
        assert.equal(write(values, "password"), "filled");
        assert.equal(pair.username!.value, "typed");
        assert.equal(pair.password!.value, "secret");
        pair.password!.value = "";
        const replaced = prepare(pair, true)!;
        pair.username!.replaceWith(pair.username!.cloneNode());
        assert.equal(replaced(values, "password"), "changed");
        assert.equal(pair.password!.value, "");
    });
    it("binds a username-only selection to the original pair after focus moves to the picker", () => {
        document.body.innerHTML = '<form><input autocomplete="username"><input type="password"></form>'.repeat(2);
        const first = document.querySelector("input")!;
        const pair = detectLogin(first)!;
        assert.equal(detectLogin(), undefined);
        const write = prepare(pair, true, first)!;
        assert.equal(write({ username: "demo", password: "secret" }, "username"), "changed");
        assert.equal(write({ password: "secret" }, "username"), "changed");
        const old = pair.password!;
        old.disabled = true;
        assert.equal(write({ username: "demo" }, "username"), "changed");
        old.disabled = false;
        assert.equal(write({ username: "demo" }, "username"), "filled");
        assert.equal(first.value, "demo");
        assert.equal(old.value, "");
        first.value = "";
        first.replaceWith(first.cloneNode());
        assert.equal(write({ username: "demo" }, "username"), "changed");
    });
});
