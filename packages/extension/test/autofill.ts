import { loginFrames, permissionKey, sameFrame } from "../src/autofill/frames";
import jsQR from "jsqr";
import sharp from "sharp";
import { setupCandidate } from "../src/autofill/totp-launcher";
import { parseSetup, destinations, saveSetup } from "../src/autofill/totp-setup";
import type { App } from "@padloc/core/src/app";
import { ExtensionPreferences, normalizePreferences } from "../src/preferences";
import { Passkey } from "@padloc/core/src/passkey";
import { readFileSync } from "fs";
import { resolve } from "path";
import { strict as assert } from "assert";
import { JSDOM } from "jsdom";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { loginPair, loginOrigin } from "@padloc/core/src/autofill";
import { launcherPlacement, outline, placement, unchanged } from "../src/autofill/placement";
import { loginOptions } from "../src/autofill/options";
import type { Runtime } from "webextension-polyfill";
import { HoverReveal } from "@padloc/app/src/lib/hover-reveal";
import { startFieldDrag } from "@padloc/app/src/lib/field-drag";
import { Vault } from "@padloc/core/src/vault";
import { detailActions } from "@padloc/app/src/lib/item-autofill";
import { faviconForUrl, itemIcon } from "@padloc/app/src/lib/item-icon";
import { canAutofill, listActions } from "../src/autofill/list";
import { ShortcutTarget } from "../src/autofill/shortcut";
import { SidebarTarget, focusedRole, allowsText } from "../src/autofill/sidebar-target";
import { emailFirstFixtures, loginFixtures } from "./login-fixtures";
import { observeLogin } from "../src/autofill/login-observation";
import { classifyLogin } from "../src/autofill/login-intent";
import { prepare, detectLogin, resolveLogin, scanLoginForms, supportsPasskeyAutofill } from "../src/autofill/dom";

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

describe("autofill destination", () => {
    it("requires explicit HTTPS origins and preserves non-default ports", () => {
        assert.equal(loginOrigin("EXAMPLE.com"), "https://example.com");
        assert.equal(loginOrigin("https://example.com:443/a"), "https://example.com");
        assert.equal(loginOrigin("example.com:8080"), "https://example.com:8080");
        for (const value of [
            "http://example.com",
            "*.example.com",
            "https://name@example.com",
            "https:///example.com",
            "example.com/path",
            "data:,",
            "https://*.co.uk",
            "//example.com",
        ])
            assert.equal(loginOrigin(value), undefined, value);
    });
    it("never treats a plain label as an identifier or guesses between credentials", () => {
        const origin = "https://example.com";
        const item = new VaultItem({
            fields: [
                new Field({ type: FieldType.Url, value: origin }),
                new Field({ type: FieldType.Text, name: "Username", value: "private text" }),
                new Field({ type: FieldType.Password, value: "secret" }),
            ],
        });
        assert.equal(loginPair(item, origin), undefined);
        assert.deepEqual(
            loginOptions(item, origin, "login").map((option) => option.action),
            ["password"]
        );
        assert.deepEqual(loginOptions(item, origin, "username"), []);
        item.fields.push(new Field({ type: FieldType.Email, value: "test@example.com" }));
        assert.equal(loginPair(item, "https://www.example.com"), undefined);
        assert.deepEqual(loginPair(item, origin), { username: item.fields[3], password: item.fields[2] });
        item.fields.push(new Field({ type: FieldType.Email, value: "other@example.com" }));
        assert.equal(loginPair(item, origin), undefined);
        item.fields.pop();
        item.fields.push(new Field({ type: FieldType.Password, value: "another" }));
        assert.equal(loginPair(item, origin), undefined);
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
        const row = detailActions(actions, item, displayed, fields)!;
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
        assert.equal(detailActions(single, item, displayed, fields)?.suggested, fields[1]);
        assert.equal(single.rows.get(item)?.suggested, item.fields[1]);
    });

    it("withholds detail actions on stale, edited or reordered copies and after session teardown", () => {
        const { app, item, data } = fixture();
        const actions = listActions(app, data, () => assert.fail("stale choice"));
        const fields = item.fields.map((field) => new Field({ ...field }));
        const displayed = { id: item.id, updated: item.updated.getTime() };
        assert.equal(detailActions(undefined, item, displayed, fields), undefined);
        assert.equal(detailActions(actions, item, undefined, fields), undefined);
        assert.equal(detailActions(actions, item, { ...displayed, id: "two" }, fields), undefined);
        assert.equal(detailActions(actions, item, { ...displayed, updated: 0 }, fields), undefined);
        assert.equal(detailActions(actions, item, displayed, fields.slice(1)), undefined);
        assert.equal(detailActions(actions, item, displayed, [...fields].reverse()), undefined);
        fields[1].value = "changed";
        assert.equal(detailActions(actions, item, displayed, fields), undefined);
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
            return detailActions(actions, item, displayed, fields)!;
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
        const previous = process.env.PL_EXTENSION_INLINE_PICKER;
        const { app, item, data } = fixture();
        const fail = () => assert.fail("Listing actions must not trigger a fill");
        data.origin = item.fields[0].value = "http://localhost:3219";
        try {
            process.env.PL_EXTENSION_INLINE_PICKER = "0";
            assert.equal(listActions(app, data, fail).rows.size, 0);
            process.env.PL_EXTENSION_INLINE_PICKER = "1";
            const row = listActions(app, data, fail).rows.get(item)!;
            assert.equal(row.suggested, item);
            assert.ok(row.login);
            assert.deepEqual([...row.fields.keys()], [item.fields[1], item.fields[3]]);
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_INLINE_PICKER;
            else process.env.PL_EXTENSION_INLINE_PICKER = previous;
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

describe("login options", () => {
    it("only offers compatible typed fields and never guesses a pair between duplicate passwords", () => {
        const origin = "https://example.com";
        const item = new VaultItem({
            fields: [
                new Field({ type: FieldType.Url, value: origin }),
                new Field({ type: FieldType.Username, name: "Handle", value: "user" }),
                new Field({ type: FieldType.Email, name: "Mail", value: "user@example.com" }),
                new Field({ type: FieldType.Text, name: "Password", value: "private text" }),
                new Field({ type: FieldType.Password, name: "Current", value: "secret" }),
                new Field({ type: FieldType.Totp, name: "Code", value: "seed" }),
            ],
        });
        const fields = (action: Parameters<typeof loginOptions>[2]) =>
            loginOptions(item, origin, action).map((o) => o.index);
        assert.deepEqual(fields("login"), [undefined, 1, 2, 4]);
        assert.deepEqual(fields("username"), [1, 2]);
        assert.deepEqual(fields("email"), [2]);
        assert.equal(loginOptions(item, origin, "login", true).find((f) => f.manualText)?.index, 3);
        for (const step of ["email", "password", "totp"] as const)
            assert.ok(!loginOptions(item, origin, step, true).some((f) => f.manualText));
        assert.deepEqual(fields("password"), [4]);
        assert.deepEqual(fields("totp"), [5]);
        item.fields.push(new Field({ type: FieldType.Password, name: "Additional", value: "secret2" }));
        assert.deepEqual(fields("login"), [1, 2, 4, 6]);
        assert.deepEqual(loginOptions(item, "https://other.example", "login"), []);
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

    it("rejects ambiguous, unsupported and malformed provisioning data", () => {
        assert.deepEqual(parseSetup(uri + "&digits=6&period=30&algorithm=SHA1", false, origin), {
            secret: key,
            account: "Demo",
        });
        assert.equal(parseSetup(key.toLowerCase(), true, origin)?.secret, key);
        assert.equal(parseSetup("123456", true, origin), undefined);
        for (const value of [
            key,
            uri.replace("totp", "hotp"),
            uri.replace(key, key + "B"),
            uri + "&digits=8",
            uri + "&period=60",
            uri + "&algorithm=SHA256",
            uri + "&secret=" + key,
            uri + "&counter=10",
            uri.replace("Demo", "%E2%80%AE"),
            uri.replace("totp/", "totp@evil/"),
        ]) {
            assert.equal(parseSetup(value, false, origin), undefined);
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

describe("Harbor sign-in demo", () => {
    const load = (file: string) => readFileSync(resolve(__dirname, "../../server/scripts/passkey-demo", file), "utf8");

    it("decodes the rendered QR to the same test key and limits HTTP setup to Harbor", async () => {
        const { window } = new JSDOM(load("index.html"));
        const previous = process.env.PL_EXTENSION_INLINE_PICKER;
        try {
            const svg = window.document.querySelector("#setup-qr")!.outerHTML;
            const data = await sharp(Buffer.from(svg)).resize(540, 540).ensureAlpha().raw().toBuffer();
            const uri = jsQR(new Uint8ClampedArray(data), 540, 540)!.data;
            const key = window.document.querySelector("#test-key")!.textContent!.trim();
            const origin = "http://localhost:3219";
            process.env.PL_EXTENSION_INLINE_PICKER = "0";
            assert.equal(parseSetup(uri, false, origin), undefined);
            process.env.PL_EXTENSION_INLINE_PICKER = "1";
            assert.deepEqual(parseSetup(uri, false, origin), { secret: key, account: "Demo" });
            assert.equal(parseSetup(uri.replace(key, "JBSWY3DPEHPK3PXP"), false, origin), undefined);
            assert.equal(parseSetup(uri, false, "http://localhost:3220"), undefined);
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_INLINE_PICKER;
            else process.env.PL_EXTENSION_INLINE_PICKER = previous;
            window.close();
        }
    });

    it("checks a six-digit code locally, rejects expired codes and restores passkey autofill", async () => {
        const { window } = new JSDOM(load("index.html"), { url: "http://localhost:3219/", runScripts: "outside-only" });
        const requests: string[] = [];
        const signals: AbortSignal[] = [];
        const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
        const element = (id: string) => window.document.getElementById(id)!;
        try {
            Object.assign(window, {
                TextEncoder,
                crypto: require("crypto").webcrypto,
                PublicKeyCredential: { parseRequestOptionsFromJSON: (options: unknown) => options },
                fetch: async (path: string) => {
                    requests.push(path);
                    return { ok: true, json: async () => ({ id: 1, publicKey: {} }) };
                },
            });
            Object.defineProperty(window.navigator, "credentials", {
                value: {
                    get: ({ signal }: { signal: AbortSignal }) => new Promise(() => signals.push(signal)),
                },
            });
            window.eval(load("demo.js"));
            await flush();
            const password = element("password") as HTMLInputElement;
            password.value = "fictional";
            element("test-code").click();
            assert.ok(signals[0].aborted);
            assert.equal(password.value, "");
            const code = element("code") as HTMLInputElement;
            assert.equal(window.document.activeElement, element("setup-title"));
            assert.equal(code.autocomplete, "one-time-code");
            assert.deepEqual(Array.from(new window.FormData(code.form!).keys()), []);
            // Six-digit suffix of the SHA-1 test vector at 59 seconds.
            code.value = "287082";
            window.Date.now = () => 59000;
            const submit = () => code.form!.onsubmit!(new window.Event("submit") as SubmitEvent);
            await submit();
            assert.equal(element("code-result").className, "success");
            window.Date.now = () => 60000;
            await submit();
            assert.equal(element("code-result").className, "error");
            assert.deepEqual(requests, ["/signin"]);
            element("back").click();
            await flush();
            assert.equal(code.value, "");
            assert.equal(signals.length, 2);
            assert.ok(!signals[1].aborted);
        } finally {
            window.close();
        }
    });

    it("replaces conditional autofill with an explicit request and restores it on cancellation", async () => {
        const { window } = new JSDOM(load("index.html"), { url: "http://localhost:3219/", runScripts: "outside-only" });
        const requests: {
            mediation: string;
            signal: AbortSignal;
            resolve: (value: unknown) => void;
            reject: (reason: unknown) => void;
        }[] = [];
        const verified: number[] = [];
        let challenge = 0;
        const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
        try {
            Object.assign(window, {
                PublicKeyCredential: { parseRequestOptionsFromJSON: (options: unknown) => options },
                fetch: async (path: string, { body }: { body: string }) => {
                    if (path === "/signin") return { ok: true, json: async () => ({ id: ++challenge, publicKey: {} }) };
                    assert.equal(path, "/verify");
                    verified.push(JSON.parse(body).id);
                    return { ok: true, json: async () => ({ name: "Alex" }) };
                },
            });
            Object.defineProperty(window.navigator, "credentials", {
                value: {
                    get: ({ mediation, signal }: { mediation: string; signal: AbortSignal }) =>
                        new Promise((resolve, reject) => requests.push({ mediation, signal, resolve, reject })),
                },
            });
            window.eval(load("demo.js"));
            await flush();
            const button = window.document.querySelector<HTMLButtonElement>("#passkey")!;
            const credential = { toJSON: () => ({ id: "test" }) };
            assert.equal(requests[0].mediation, "conditional");
            button.click();
            await flush();
            assert.ok(requests[0].signal.aborted);
            assert.equal(requests[1].mediation, "required");
            assert.ok(button.disabled);
            requests[0].resolve(credential);
            requests[1].reject(new window.DOMException("Cancelled", "NotAllowedError"));
            await flush();
            assert.equal(requests[2].mediation, "conditional");
            assert.deepEqual(verified, []);
            button.click();
            await flush();
            assert.equal(requests[3].mediation, "required");
            requests[3].resolve(credential);
            await flush();
            assert.deepEqual(verified, [4]);
            assert.match(window.document.querySelector("#status")!.textContent!, /Signed in as Alex/);
            window.document.querySelector<HTMLButtonElement>("#restart")!.click();
            await flush();
            assert.equal(requests[4].mediation, "conditional");
            requests[4].resolve(credential);
            await flush();
            assert.deepEqual(verified, [4, 5]);
        } finally {
            window.close();
        }
    });
});

describe("autofill document", () => {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    let dom: JSDOM;
    beforeEach(() => {
        dom = new JSDOM('<form><input type="password"></form>', { url: "https://example.com/login" });
        for (const key of [
            "window",
            "AbortController",
            "Element",
            "document",
            "location",
            "HTMLFormElement",
            "HTMLInputElement",
            "ShadowRoot",
            "Event",
            "innerWidth",
            "innerHeight",
            "getComputedStyle",
        ]) {
            originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
        }
        dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
            return {
                left: 0,
                top: Array.from(document.querySelectorAll("input")).indexOf(this as HTMLInputElement) * 40,
                width: 150,
                height: 32,
            } as DOMRect;
        };
        document.elementFromPoint = (_, y) => document.querySelectorAll("input")[Math.floor(y / 40)] ?? null;
    });
    afterEach(() => {
        dom.window.close();
        originals.forEach((value, key) =>
            value ? Object.defineProperty(globalThis, key, value) : Reflect.deleteProperty(globalThis, key)
        );
    });
    function observeSidebar(target = new SidebarTarget()) {
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        const messages: any[] = [];
        let disconnect!: () => void;
        let preview!: (message: unknown) => void;
        target.watch({
            onMessage: { addListener: (listener: typeof preview) => (preview = listener) },
            postMessage: (msg: unknown) => messages.push(msg),
            onDisconnect: { addListener: (listener: () => void) => (disconnect = listener) },
            disconnect: () => {},
        } as unknown as Runtime.Port);
        return { target, messages, disconnect, preview };
    }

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

    it("restricts HTTP login fills to the local Harbor form and its exact saved URL", () => {
        const previous = process.env.PL_EXTENSION_INLINE_PICKER;
        const origin = "http://localhost:3219";
        const url = new Field({ type: FieldType.Url, value: origin });
        const item = new VaultItem({
            fields: [
                url,
                new Field({ type: FieldType.Username, value: "alex@example.test" }),
                new Field({ type: FieldType.Password, value: "fixture" }),
            ],
        });
        try {
            dom.reconfigure({ url: origin + "/" });
            document.body.innerHTML = readFileSync(
                resolve(__dirname, "../../server/scripts/passkey-demo/index.html"),
                "utf8"
            );
            const [user, password] = Array.from(document.querySelectorAll("input"));
            user.disabled = password.disabled = false;
            process.env.PL_EXTENSION_INLINE_PICKER = "0";
            assert.equal(detectLogin(user), undefined);
            assert.deepEqual(loginOptions(item, origin, "login"), []);
            process.env.PL_EXTENSION_INLINE_PICKER = "1";
            assert.equal(loginOrigin(origin), undefined);
            assert.equal(loginPair(item, origin), undefined);
            assert.deepEqual(
                loginOptions(item, origin, "login").map((o) => o.action),
                ["login", "username", "password"]
            );
            for (const other of [
                "localhost:3219",
                "https://localhost:3219",
                "http://localhost:3220",
                origin + "/other",
                "http://127.0.0.1:3219",
            ]) {
                url.value = other;
                assert.deepEqual(loginOptions(item, origin, "login"), []);
            }
            url.value = origin;
            assert.deepEqual(loginOptions(item, origin, "login", true), []);
            assert.deepEqual(loginOptions(item, origin, "password"), []);
            assert.equal(supportsPasskeyAutofill(user), true);
            user.focus();
            const targets = detectLogin(user)!;
            assert.deepEqual(targets, { username: user, password });
            assert.equal(allowsText(targets), false);
            const write = prepare(targets, true, user)!;
            const form = user.form!;
            form.method = "get";
            assert.equal(detectLogin(user), undefined);
            form.method = "post";
            form.action = "http://localhost:3220/";
            assert.equal(detectLogin(user), undefined);
            form.action = "/";
            const values = { username: "alex@example.test", password: "fixture" };
            assert.equal(write(values), "filled");
            assert.equal(password.value, values.password);
            assert.deepEqual(Array.from(new dom.window.FormData(form).keys()), []);
            const code = document.querySelector<HTMLInputElement>("#code")!;
            const key = document.getElementById("test-key")!.textContent!.trim();
            const totp = new Field({ type: FieldType.Totp, value: key });
            item.fields.push(totp);
            assert.equal(loginOptions(item, origin, "totp")[0].totp, totp);
            totp.value = "JBSWY3DPEHPK3PXP";
            assert.deepEqual(loginOptions(item, origin, "totp"), []);
            totp.value = key;
            form.hidden = true;
            code.form!.hidden = false;
            code.focus();
            assert.deepEqual(detectLogin(), { totp: code });
            assert.equal(prepare({ totp: code }, true)!({ totp: "012345" }), "filled");
            assert.equal(code.value, "012345");
            code.form!.method = "get";
            assert.equal(detectLogin(code), undefined);
            code.form!.method = "post";
            form.hidden = false;
            dom.reconfigure({ url: origin + "/other" });
            assert.equal(detectLogin(user), undefined);
            assert.equal(detectLogin(code), undefined);
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_INLINE_PICKER;
            else process.env.PL_EXTENSION_INLINE_PICKER = previous;
        }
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
    it("recognizes GitHub's sign-in pair without targeting the hidden anti-bot field", () => {
        document.body.innerHTML = `
            <form method="post" action="/session">
                <input name="login" autocomplete="username" autofocus>
                <input type="password" name="password" autocomplete="current-password">
                <input type="text" name="required_field_9508" hidden>
                <input type="submit" value="Sign in">
            </form>`;
        const [username, password, trap] = Array.from(document.querySelectorAll("input"));
        const targets = detectLogin();
        assert.deepEqual(targets, { username, password });
        const values = { username: "test@example.com", password: "secret" };
        const write = prepare(targets!, true)!;
        trap.hidden = false;
        assert.equal(write(values), "changed");
        assert.equal(username.value, "");
        assert.equal(password.value, "");
        trap.hidden = true;
        assert.equal(prepare(detectLogin()!, true)!(values), "filled");
        assert.equal(username.value, values.username);
        assert.equal(password.value, values.password);
        assert.equal(trap.value, "");
    });
    it("only fills the visible pair and invalidates it when a later step becomes active", () => {
        document.body.innerHTML = `<form>
            <section hidden><input type="tel"></section>
            <input type="email" autocomplete="email"><input type="password" autocomplete="current-password">
            <div style="display:none"><input type="email" name="_username"><input type="password" name="_password" autocomplete="off"></div>
            <button>Log in</button></form>`;
        const [phone, username, password, mirror, secret] = Array.from(document.querySelectorAll("input"));
        const targets = detectLogin();
        assert.deepEqual(targets, { username, password });
        const stale = prepare(targets!, true)!;
        for (const extra of [phone, mirror, secret]) {
            assert.equal(detectLogin(extra), undefined);
            extra.value = "1";
            assert.equal(stale.unchanged(), false);
            extra.value = "";
        }
        const values = { username: "test@example.com", password: "example" };
        phone.parentElement!.hidden = false;
        assert.equal(stale(values), "changed");
        assert.equal(username.value, "");
        phone.parentElement!.hidden = true;
        assert.equal(prepare(targets!, true)!(values), "filled");
        assert.deepEqual(
            [phone, username, password, mirror, secret].map((el) => el.value),
            ["", values.username, values.password, "", ""]
        );
    });

    it("withholds the password if an ignored code field changes after the username write", () => {
        for (const change of ["reveal", "populate", "destination"]) {
            document.body.innerHTML = `<form>
                <input autocomplete="username"><input type="password" autocomplete="current-password">
                <div hidden><input autocomplete="one-time-code"></div></form>`;
            const [username, password, code] = Array.from(document.querySelectorAll("input"));
            const write = prepare(detectLogin()!, true)!;
            username.addEventListener("input", () => {
                if (change === "reveal") code.parentElement!.hidden = false;
                if (change === "populate") code.value = "123";
                if (change === "destination") code.setAttribute("formaction", "https://other.example");
            });
            assert.equal(write({ username: "demo", password: "example" }), "partial", change);
            assert.equal(password.value, "");
        }
    });

    it("keeps ambiguous inputs and hidden credential fields out of automatic detection", () => {
        for (const extra of [
            '<input type="text">',
            '<input aria-hidden="true" tabindex="-1">',
            "<input disabled>",
            "<input readonly>",
            '<input style="width:0;height:0">',
            '<input style="opacity:0" autocomplete="one-time-code">',
            '<input style="position:absolute;left:-2000px">',
            '<input style="visibility:hidden">',
            '<input type="text" hidden style="display:block">',
            '<input type="text" hidden autocomplete="username">',
            '<input type="password" hidden autocomplete="new-password">',
            '<input type="password" hidden>',
        ]) {
            document.body.innerHTML =
                '<form><input autocomplete="username"><input type="password" autocomplete="current-password">' +
                extra +
                "</form>";
            assert.equal(detectLogin(), undefined, extra);
        }
    });
    for (const [name, html, expected] of loginFixtures) {
        it("explains the detection result for " + name, () => {
            document.body.innerHTML = html;
            const results = Array.from(scanLoginForms());
            assert.equal(results.length, 1);
            const [result] = results;
            if ("reason" in result) {
                assert.deepEqual(result, { reason: expected });
                assert.equal(detectLogin(), undefined);
                return;
            }
            assert.equal(result.step, expected);
            const roles =
                expected === "login" ? ["username", "password"] : [expected === "email" ? "username" : expected];
            assert.deepEqual(Object.keys(result.targets), roles);
            assert.deepEqual(detectLogin(), result.targets);
        });
    }

    it("classifies an observation without reading live controls or retaining entered values", () => {
        document.body.innerHTML =
            '<main><h1>Sign in</h1><form><label>Email<input type="email" name="user"></label><button>Continue</button></form></main>';
        const input = document.querySelector("input")!;
        input.value = "private@example.test";
        const observation = observeLogin([input]);
        if ("reason" in observation) assert.fail(observation.reason);
        const facts = structuredClone(observation.facts);
        assert.ok(!JSON.stringify(facts).includes(input.value));
        const write = prepare(detectLogin()!, true)!;
        document.querySelector("h1")!.textContent = "Newsletter";
        assert.deepEqual(classifyLogin(facts), { step: "email", isolated: true });
        assert.deepEqual(Array.from(scanLoginForms()), [{ reason: "no-login-evidence" }]);
        assert.equal(write({ username: "other@example.test" }), "changed");
        assert.equal(input.value, "private@example.test");
    });

    it("reads form controls once per group and rechecks external submitters before writing", () => {
        document.body.innerHTML = '<form id="login"><input autocomplete="username"><input type="password"></form>';
        const descriptor = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, "elements")!;
        let reads = 0;
        Object.defineProperty(HTMLFormElement.prototype, "elements", {
            ...descriptor,
            get() {
                reads++;
                return descriptor.get!.call(this);
            },
        });
        const targets = detectLogin()!;
        assert.equal(reads, 1);
        const write = prepare(targets, true)!;
        document.body.insertAdjacentHTML(
            "beforeend",
            '<input type="image" form="login" formaction="https://other.example">'
        );
        assert.deepEqual(Array.from(scanLoginForms()), [{ reason: "unsafe-destination" }]);
        assert.equal(write({ username: "user", password: "secret" }), "changed");
        assert.equal(targets.username!.value, "");
        assert.equal(targets.password!.value, "");
    });

    it("never uses a typed value as a sign-in heading", () => {
        document.body.innerHTML =
            '<form><input type="email" role="heading" value="Sign in"><button>Continue</button></form>';
        assert.deepEqual(Array.from(scanLoginForms()), [{ reason: "no-login-evidence" }]);
    });

    it("separates a short password field with a reveal button from a rejected login", () => {
        document.body.innerHTML = '<form><input><input type="password"><button type="button">Reveal</button></form>';
        const [result] = scanLoginForms();
        if ("reason" in result) assert.fail(result.reason);
        assert.equal(result.step, "login");
        const field = result.targets.password!;
        const host = document.createElement("span");
        const reveal = document.querySelector("button")!;
        field.getBoundingClientRect = () =>
            ({ left: 0, top: 40, bottom: 62, right: 150, height: 22, width: 150 } as DOMRect);
        document.elementsFromPoint = (x) => [host, x >= 150 ? reveal : field];
        assert.deepEqual(launcherPlacement(field, host), { reason: "no-room-for-icon" });
        assert.deepEqual(detectLogin(), result.targets);
        document.elementsFromPoint = () => [host, document.body];
        assert.deepEqual(launcherPlacement(field, host), { left: 154, top: 38 });
    });

    it("keeps the launcher clear of adjacent controls, including on short and RTL inputs", () => {
        document.body.innerHTML = '<div><input type="password"><button type="button">Reveal</button><a>Help</a></div>';
        const field = document.querySelector("input")!;
        const reveal = document.querySelector("button")!;
        const host = document.createElement("span");
        const box = (left: number, width: number, height: number) =>
            ({ left, top: 60 - height / 2, bottom: 60 + height / 2, right: left + width, width, height } as DOMRect);
        field.getBoundingClientRect = () => box(50, 290, 17);
        reveal.getBoundingClientRect = () => box(352, 32, 32);
        const blocked = document.querySelector("a")!;
        document.elementsFromPoint = (x) => [host, x >= 352 && x <= 384 ? reveal : document.body];
        assert.deepEqual(launcherPlacement(field, host), { left: 388, top: 47 });
        document.elementsFromPoint = (x) => [host, x < 50 ? document.body : x <= 384 ? reveal : blocked];
        assert.deepEqual(launcherPlacement(field, host), { left: 20, top: 47 });
        document.elementsFromPoint = () => [host, blocked];
        assert.deepEqual(launcherPlacement(field, host), { reason: "no-room-for-icon" });
        field.style.direction = "rtl";
        field.getBoundingClientRect = () => box(100, 290, 40);
        reveal.getBoundingClientRect = () => box(60, 36, 36);
        document.elementsFromPoint = (x) => [host, x > 55 ? reveal : document.body];
        assert.deepEqual(launcherPlacement(field, host), { left: 30, top: 47 });
    });

    it("requires focus to choose between recognized forms", () => {
        document.body.innerHTML = '<form><input><input type="password"></form>'.repeat(2);
        assert.deepEqual(resolveLogin(), { reason: "ambiguous-forms" });
        assert.equal(detectLogin(), undefined);
        const first = document.querySelector("input")!;
        first.focus();
        assert.equal(detectLogin()?.username, first);
    });
    it("skips unrelated form layout checks for an explicit field and irrelevant submit labels during a full scan", () => {
        const login =
            '<form><h2>Sign in</h2><input autocomplete="username"><input type="password"><button>Log in</button></form>';
        document.body.innerHTML =
            '<form><h2>Search</h2><input name="search"><button>Search</button></form>' + login + login;
        const [search, other, selected] = Array.from(document.forms);
        const username = selected.querySelector("input")!;
        const styled = new Set<Element>();
        const read = getComputedStyle;
        Object.defineProperty(globalThis, "getComputedStyle", {
            value: (element: Element) => {
                styled.add(element);
                return read(element);
            },
        });
        assert.equal(detectLogin(username)?.username, username);
        assert.ok(!Array.from(styled).some((el) => other.contains(el)));
        assert.deepEqual(resolveLogin(), { reason: "ambiguous-forms" });
        assert.ok(styled.has(other.querySelector("h2")!));
        assert.ok(!styled.has(search.querySelector("button")!));
        assert.ok(!styled.has(search.querySelector("h2")!));
    });
    it("keeps document limits and external controls in scope for an explicit field", () => {
        const pair = '<form id="login"><input autocomplete="username"><input type="password"></form>';
        for (const extra of ["<input>".repeat(199), "<hr>".repeat(5000)]) {
            document.body.innerHTML = pair + extra;
            const username = document.querySelector("input")!;
            assert.deepEqual(Array.from(scanLoginForms(username)), [{ reason: "scan-limit" }]);
            assert.equal(detectLogin(username), undefined);
        }
        document.body.innerHTML = pair + '<input form="login" autocomplete="new-password">';
        assert.deepEqual(Array.from(scanLoginForms(document.querySelector("input")!)), [{ reason: "new-password" }]);
    });
    it("leaves submission to the site but checks the form and every submit destination", () => {
        for (const method of ["", "get", "post", "dialog", "invalid"]) {
            document.body.innerHTML = `<form id="login"><input name="user"><input type="password" name="password"></form>
                <button form="login" formmethod="get" formaction="/session">Sign in</button>`;
            const form = document.querySelector("form")!;
            if (method) form.setAttribute("method", method);
            const button = document.querySelector("button")!;
            const values = { username: "test", password: "secret" };
            const targets = detectLogin()!;
            targets.username!.focus();
            assert.equal(allowsText(targets), false);
            const write = prepare(targets, true)!;
            button.setAttribute("formaction", "https://other.example");
            assert.equal(detectLogin(), undefined);
            assert.equal(write(values), "changed");
            assert.equal(targets.password!.value, "");
            button.setAttribute("formaction", "/session");
            assert.equal(prepare(detectLogin()!, true)!(values), "filled");
            assert.equal(form.getAttribute("method"), method || null);
            assert.equal(button.getAttribute("formmethod"), "get");
            form.action = "https://other.example";
            assert.equal(detectLogin(), undefined);
        }
    });
    it("rejects cross-origin submit destinations on external image buttons", () => {
        document.body.innerHTML = `<form id="login"><input name="user"><input type="password" name="password"></form>
            <input form="login" type="image" formmethod="get">`;
        assert.ok(detectLogin());
        document.querySelector('input[type="image"]')!.setAttribute("formaction", "https://other.example");
        assert.equal(detectLogin(), undefined);
    });
    it("recognizes only a trailing webauthn token on the input itself", () => {
        const input = document.createElement("input");
        for (const value of ["username webauthn", "section-login username  WebAuthn ", "webauthn"]) {
            input.setAttribute("autocomplete", value);
            assert.ok(supportsPasskeyAutofill(input));
        }
        for (const value of ["username", "username notwebauthn", "webauthn username", ""]) {
            input.setAttribute("autocomplete", value);
            assert.ok(!supportsPasskeyAutofill(input));
        }
    });
    it("offers only an email through the picker on Booking.com's methodless username step", () => {
        document.body.innerHTML = `<form class="nw-signin" novalidate>
            <div style="width: 0; height: 0; overflow: hidden">
                <input type="password" name="password" autocomplete="current-password" aria-hidden="true" tabindex="-1">
            </div>
            <input type="email" name="username" autocomplete="username webauthn" id="username">
            <button type="submit">Continue with email</button>
        </form>`;
        const [placeholder, username] = Array.from(document.querySelectorAll("input"));
        const wrapper = placeholder.parentElement!;
        const rect = wrapper.getBoundingClientRect();
        wrapper.getBoundingClientRect = () => ({ ...rect, width: 0, height: 0 });
        username.focus();
        const targets = detectLogin()!;
        assert.deepEqual(targets, { username });
        assert.ok(prepare({ username }));
        assert.equal(prepare({ password: placeholder }), undefined);
        const values = { username: "test@example.com" };
        document.addEventListener("submit", () => assert.fail("submitted"));
        for (const [element, name, value] of [
            [placeholder, "aria-hidden", "false"],
            [placeholder, "tabindex", "0"],
            [placeholder, "autocomplete", "new-password"],
            [placeholder, "style", "position:fixed"],
            [wrapper, "style", "overflow:visible"],
        ] as const) {
            const write = prepare(detectLogin()!, true)!;
            const original = element.getAttribute(name);
            element.setAttribute(name, value);
            assert.equal(detectLogin(), undefined);
            assert.equal(write(values), "changed");
            if (original === null) element.removeAttribute(name);
            else element.setAttribute(name, original);
        }
        const write = prepare(targets, true)!;
        wrapper.getBoundingClientRect = () => rect;
        assert.equal(write(values), "changed");
        wrapper.getBoundingClientRect = () => ({ ...rect, width: 0, height: 0 });
        for (const invalid of ["handle", "a@b,c@d", "test @example.com", "a@b@c", "a@b/path", "a@-example.com"])
            assert.equal(prepare(targets, true)!({ username: invalid }), "changed");
        assert.equal(prepare(targets, true)!({ ...values, password: "secret" }), "changed");
        assert.equal(prepare(targets, true)!({ ...values, totp: "123456" }), "changed");
        assert.equal(username.value, "");
        assert.equal(prepare(targets, true)!(values), "filled");
        assert.equal(username.value, values.username);
        assert.equal(placeholder.value, "");
        assert.deepEqual(detectLogin(), { username });
        const { messages, preview, disconnect } = observeSidebar();
        let outlined = false;
        username.animate = () => {
            outlined = true;
            return { cancel() {} } as Animation;
        };
        preview({ token: messages[0].token, role: "username" });
        assert.ok(outlined);
        disconnect();
        assert.equal(prepare(detectLogin()!, true)!({ username: "other@example.com" }), "filled");
        assert.equal(username.value, "other@example.com");
    });
    it("limits a collapsed Atlassian-style step to the email and invalidates it on expansion", () => {
        document.body.innerHTML = `<form id="form-login">
            <div style="overflow:hidden"><input type="email" name="username" autocomplete="username"></div>
            <section style="visibility:hidden;opacity:0;overflow:hidden;height:0">
                <div><input type="password" name="password" autocomplete="current-password"></div>
                <button type="button">Show</button>
            </section>
            <input type="checkbox" name="remember"><button type="submit">Continue</button>
        </form>`;
        const [username, password, remember] = Array.from(document.querySelectorAll("input"));
        const section = document.querySelector("section")!;
        const rect = section.getBoundingClientRect();
        section.getBoundingClientRect = () => ({ ...rect, height: 0 });
        username.focus();
        assert.deepEqual(detectLogin(), { username });
        const { messages, preview, disconnect } = observeSidebar();
        let offset: string | undefined;
        username.animate = (frames) => {
            offset = (frames as Keyframe[])[0].outlineOffset as string;
            return { cancel() {} } as Animation;
        };
        preview({ token: messages[0].token, role: "username" });
        assert.equal(offset, "-3px");
        disconnect();
        const values = { username: "test@example.com" };
        const stale = prepare(detectLogin()!, true)!;
        section.style.visibility = "visible";
        assert.equal(detectLogin(), undefined);
        assert.equal(stale(values), "changed");
        section.style.visibility = "hidden";
        password.value = "existing";
        assert.equal(detectLogin(), undefined);
        password.value = "";
        remember.setAttribute("formaction", "https://other.example");
        assert.equal(detectLogin(), undefined);
        remember.removeAttribute("formaction");
        assert.equal(prepare(detectLogin()!, true)!({ username: "handle" }), "changed");
        assert.equal(prepare(detectLogin()!, true)!(values), "filled");
        assert.equal(password.value, "");
        assert.equal(remember.checked, false);
    });
    it("treats a single explicit identifier as a separate step while an empty password is deliberately hidden", () => {
        for (const [type, control] of [
            ["email", '<input type="password" aria-hidden="true" tabindex="-1" style="position:fixed;opacity:0">'],
            [
                "email",
                '<div style="opacity:0"><input type="password" autocomplete="current-password" aria-hidden="true" tabindex="-1"></div>',
            ],
            ["text", '<input type="password" name="password" style="position:absolute;opacity:0">'],
            [
                "text",
                '<div aria-hidden="true" style="opacity:0;position:fixed;overflow:hidden"><div><input type="password" autocomplete="current-password" tabindex="-1"></div></div>',
            ],
        ]) {
            document.body.innerHTML = `<form method="post"><input type="${type}" autocomplete="username webauthn">${control}</form>`;
            const [username, password] = Array.from(document.querySelectorAll("input"));
            const wrapper = document.querySelector("div");
            if (wrapper) {
                const rect = wrapper.getBoundingClientRect();
                wrapper.getBoundingClientRect = () => ({ ...rect, height: 0 });
            }
            assert.deepEqual(detectLogin(), { username }, control);
            assert.equal(detectLogin(password), undefined);
            assert.equal(prepare({ password }), undefined);
            const fill = () => prepare(detectLogin()!, true)!;
            const values = { username: "example@example.test" };
            assert.equal(fill()(values), "filled");
            assert.equal(password.value, "");
            const changed = fill();
            password.value = "existing";
            assert.equal(detectLogin(), undefined);
            assert.equal(changed(values), "changed");
            password.value = "";
            const stale = fill();
            password.removeAttribute("style");
            password.removeAttribute("aria-hidden");
            username.after(password);
            assert.deepEqual(detectLogin(), { username, password });
            assert.equal(stale({ username: "other@example.test" }), "changed");
            assert.equal(username.value, values.username);
        }
    });
    it("keeps the complete login destination bound to both fields, including referral parameters", () => {
        document.body.innerHTML = `<form action="/login?signupOrigin=nav">
            <input autocomplete="username"><input type="password" autocomplete="current-password">
            <button>Log in</button></form>`;
        const form = document.forms[0];
        const values = { username: "test", password: "example" };
        const stale = prepare(detectLogin()!, true)!;
        form.action = "/login?signupOrigin=footer";
        assert.equal(stale(values), "changed");
        assert.ok(Array.from(form.querySelectorAll("input")).every((input) => !input.value));
        assert.equal(prepare(detectLogin()!, true)!(values), "filled");
    });
    it("rechecks the local action before filling an inferred identifier", () => {
        for (const [html, value] of [
            [
                '<h1>Log in</h1><form><input name="login" placeholder="Email or username"><button>Sign In</button></form>',
                "handle",
            ],
            [
                '<h2>Log in</h2><form><label>Username<input name="username"></label><button>Next</button></form>',
                "handle",
            ],
            [
                '<form><input autocomplete="email webauthn" name="email" placeholder="Enter email"><input type="password" style="display:none"><button>Sign in</button></form>',
                "test@example.com",
            ],
            [
                '<h2>Sign in with email</h2><input type="email" placeholder="Enter your email address"><input type="checkbox"><button>Continue</button>',
                "test@example.com",
            ],
        ]) {
            document.body.innerHTML = `<section>${html}</section>`;
            const username = document.querySelector("input")!;
            const button = document.querySelector("button")!;
            const targets = detectLogin(username)!;
            assert.deepEqual(targets, { username });
            assert.equal(allowsText(targets), false);
            const stale = prepare(targets, true)!;
            const previous = button.textContent;
            button.textContent = "Create an account";
            assert.equal(stale({ username: value }), "changed");
            assert.equal(username.value, "");
            button.textContent = previous;
            assert.equal(prepare(targets, true)!({ username: value }), "filled");
        }
    });
    it("only fills an email while a skipped absolute password is fully clipped inside its positioning container", () => {
        document.body.innerHTML = `<section><h2>Create an account or sign in</h2><form>
            <input type="text" name="email" autocomplete="email" aria-label="Your email address or profile URL">
            <div style="overflow:hidden"><label style="position:relative">
                <input type="password" name="password" autocomplete="current-password" tabindex="-1" aria-hidden="true" style="position:absolute">
            </label></div><button>Continue</button></form></section>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        const clip = document.querySelector("div")!;
        const container = document.querySelector("label")!;
        let size = 0;
        clip.getBoundingClientRect = () => ({ height: size, width: size } as DOMRect);
        const targets = detectLogin(username)!;
        assert.deepEqual(targets, { username });
        assert.equal(detectLogin(password), undefined);
        assert.equal(prepare({ password }), undefined);
        const fill = () => prepare(targets, true)!;
        const values = { username: "test@example.com" };
        assert.equal(fill()({ username: "handle" }), "changed");
        assert.equal(fill()({ ...values, password: "example" }), "changed");
        const stale = fill();
        size = 1;
        assert.equal(stale(values), "changed");
        size = 0;
        for (const [element, attribute, value] of [
            [clip, "style", "overflow:visible"],
            [clip, "style", "overflow:hidden;display:contents"],
            [container, "style", "position:static"],
            [password, "tabindex", "0"],
            [password, "autocomplete", "new-password"],
            [password, "style", "position:fixed"],
            [username, "autocomplete", "username"],
        ] as const) {
            const original = element.getAttribute(attribute)!;
            element.setAttribute(attribute, value);
            assert.equal(detectLogin(), undefined, value);
            element.setAttribute(attribute, original);
        }
        assert.equal(username.value, "");
        assert.equal(fill()(values), "filled");
        assert.equal(password.value, "");
    });
    it("requires an explicit sign-in control and a labeled username before inferring a username step", () => {
        document.body.innerHTML = `<form method="post"><label>Username or email address<input name="username"></label>
            <button type="submit" name="signin">Next</button></form>`;
        const username = document.querySelector("input")!;
        username.focus();
        const targets = detectLogin()!;
        assert.deepEqual(targets, { username });
        assert.equal(allowsText(targets), false);
        const stale = prepare(targets, true)!;
        const button = document.querySelector("button")!;
        button.name = "next";
        assert.equal(detectLogin(), undefined);
        assert.equal(stale({ username: "test" }), "changed");
        button.name = "signin";
        assert.equal(prepare(detectLogin()!, true)!({ username: "test" }), "filled");
        username.before(" Reset password ");
        assert.equal(detectLogin(), undefined);
    });

    it("limits unified sign-in steps to an email and never treats the hidden mirror as a target", () => {
        for (const markup of [
            '<label>Enter your email<input name="email" autocomplete="email"></label><button>Sign up or sign in</button>',
            '<h1>Log in or sign up</h1><label>Phone number or email<input id="phone-or-email" autocomplete="tel-national"></label><button>Continue</button>',
            '<div style="display:none"><input name="userName" autocomplete="username" tabindex="-1" aria-hidden="true"></div><label>Phone number or email<input name="Phone number or email (required)" autocomplete="off"></label><button>Continue</button>',
        ]) {
            document.body.innerHTML = `<form id="sign-in-form" method="post">${markup}</form>`;
            const username = document.querySelector("label input") as HTMLInputElement;
            username.focus();
            assert.deepEqual(detectLogin(), { username });
            const { messages, disconnect } = observeSidebar();
            assert.equal(messages[0].action, "email");
            assert.equal(messages[0].allowText, undefined);
            disconnect();
            const fill = () => prepare(detectLogin()!, true)!;
            assert.equal(fill()({ username: "handle" }), "changed");
            assert.equal(fill()({ username: "test@example.com", password: "secret" }), "changed");
            assert.equal(fill()({ username: "test@example.com" }), "filled");
            const mirror = document.querySelector<HTMLInputElement>("div input");
            if (mirror) {
                assert.equal(mirror.value, "");
                const stale = fill();
                mirror.parentElement!.style.display = "block";
                assert.equal(stale({ username: "other@example.com" }), "changed");
                assert.equal(detectLogin(), undefined);
            }
        }
    });

    it("requires a local login action and independent evidence for a standalone email field", () => {
        const field = '<input type="text" autocomplete="email" aria-label="Work email">';
        const title = "<h1>Log in to your account</h1>";
        const next = "<button>Next</button>";
        for (const html of [
            field + next,
            title + field,
            title + field + "<button hidden>Next</button>",
            title + field + next + "<button>Register</button>",
            title + field + next + '<button formaction="/submit">Help</button>',
            title + "<section>" + field + next + "</section>",
            title + field + next + "<textarea></textarea>",
            title + field + next + "<div contenteditable></div>",
            title + field.replace("Work email", "Billing email") + next,
            title + field.replace("email", "off") + next,
            "<h1>Reset password</h1>" + field + next,
            "<h1>Welcome back</h1>" + field + next,
        ]) {
            document.body.innerHTML = "<main>" + html + "</main>";
            assert.equal(detectLogin(), undefined, html);
        }
        for (const html of [
            title + "<div>".repeat(7) + field + "</div>".repeat(7) + next,
            "<h1>Welcome to Example</h1>" +
                field.replace("<input", '<input id="loginEmail"') +
                "<button>Continue</button>",
        ]) {
            document.body.innerHTML = "<main>" + html + "</main>";
            const username = document.querySelector("input")!;
            const targets = detectLogin()!;
            assert.deepEqual(targets, { username });
            assert.equal(allowsText(targets), false);
            const write = prepare(targets, true)!;
            assert.equal(write({ username: "handle" }), "changed");
            assert.equal(write({ username: "test@example.com", password: "secret" }), "changed");
            assert.equal(write({ username: "test@example.com" }), "filled");
            const stale = prepare(targets, true)!;
            document.querySelector("button")!.textContent = "Subscribe";
            assert.equal(stale({ username: "next@example.com" }), "changed");
        }
    });

    it("requires local sign-in provider choices on a formless email step", () => {
        document.body.innerHTML = `<main><div><input type="email" name="email" autocomplete="email webauthn"
            aria-label="Enter phone number or email"></div><button>Continue</button></main>`;
        const username = document.querySelector("input")!;
        assert.equal(detectLogin(), undefined);
        const provider = document.createElement("button");
        provider.textContent = "Continue with Example";
        document.body.append(provider);
        assert.equal(detectLogin(), undefined, "another part of the page cannot supply the hint");
        document.querySelector("main")!.append(provider);
        assert.deepEqual(detectLogin(), { username });
        const write = prepare(detectLogin()!, true)!;
        provider.setAttribute("formaction", "https://other.example");
        assert.equal(write({ username: "test@example.com" }), "changed");
        provider.removeAttribute("formaction");
        username.after(document.createElement("input"));
        assert.equal(detectLogin(), undefined);
    });

    it("ignores only dormant CAPTCHA and phone-code controls on the email step, checking every destination", () => {
        document.body.innerHTML = `<form method="post">
            <div style="display:none"><select name="phoneCode"></select></div>
            <input type="email" autocomplete="username webauthn" name="login_email">
            <div style="display:none"><input name="captchaCode" autocomplete="off"></div>
            <button>Next</button><div style="display:none">
                <input type="password"><input name="captcha" autocomplete="off">
            </div></form>`;
        const [username, captcha, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username });
        const fill = () => prepare(detectLogin()!, true)!;
        const values = { username: "test@example.com" };
        assert.equal(fill()(values), "filled");
        assert.equal(password.value, "");
        assert.equal(captcha.value, "");
        for (const control of [captcha, password, document.querySelector("select")!]) {
            const stale = fill();
            control.parentElement!.style.display = "block";
            assert.equal(stale({ username: "other@example.com" }), "changed");
            control.parentElement!.style.display = "none";
            control.setAttribute("formaction", "https://other.example");
            assert.equal(detectLogin(), undefined);
            control.removeAttribute("formaction");
        }
        captcha.value = "entered";
        assert.equal(detectLogin(), undefined);
        captcha.value = "";
        captcha.name = "other";
        assert.equal(detectLogin(), undefined);
    });

    it("requires a concealed, skipped, empty current password under a collapsed offscreen wrapper", () => {
        document.body.innerHTML = `<form><input type="email" autocomplete="username">
            <div aria-hidden="true" style="position:fixed"><input type="password" autocomplete="current-password" tabindex="-1"></div></form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        const wrapper = password.parentElement!;
        const rect = password.getBoundingClientRect();
        wrapper.getBoundingClientRect = () => ({ ...rect, top: innerHeight, height: 0 });
        password.getBoundingClientRect = () => ({ ...rect, top: innerHeight + 24 });
        assert.deepEqual(detectLogin(), { username });
        const stale = prepare(detectLogin()!, true)!;
        password.tabIndex = 0;
        assert.equal(stale({ username: "test@example.com" }), "changed");
        password.tabIndex = -1;
        password.value = "existing";
        assert.equal(detectLogin(), undefined);
        password.value = "";
        wrapper.removeAttribute("aria-hidden");
        assert.equal(detectLogin(), undefined);
    });

    it("requires a local sign-in prompt and an advance action for email-first steps", () => {
        for (const [prompt, field, action] of emailFirstFixtures) {
            document.body.innerHTML = `<main>${prompt}<div><form method="post">${field}<button disabled>${action}</button></form></div>
                <form><button>Continue with a provider</button></form></main>`;
            const username = document.querySelector("input")!;
            assert.deepEqual(detectLogin(), { username }, field);
            username.focus();
            const { messages, disconnect } = observeSidebar();
            assert.equal(messages[0].action, "email");
            assert.equal(messages[0].allowText, undefined);
            disconnect();
            const fill = () => prepare(detectLogin()!, true)!;
            assert.equal(fill()({ username: "handle" }), "changed");
            assert.equal(fill()({ username: "test@example.com", password: "secret" }), "changed");
            assert.equal(fill()({ username: "test@example.com" }), "filled");
            const stale = fill();
            document.querySelector("button")!.textContent = "Subscribe";
            assert.equal(stale({ username: "other@example.com" }), "changed");
            assert.equal(username.value, "test@example.com");
        }
    });

    it("allows read-only status outputs but rechecks editable controls and destinations on username steps", () => {
        document.body.innerHTML = `<form method="post"><label>Username or email address<input name="username"></label>
            <button type="submit" name="signin">Next</button><output></output><output>Ready</output></form>`;
        const username = document.querySelector("input")!;
        const status = document.querySelector("output")!;
        assert.deepEqual(detectLogin(), { username });
        const stale = prepare(detectLogin()!, true)!;
        status.setAttribute("contenteditable", "true");
        assert.equal(stale({ username: "test" }), "changed");
        status.removeAttribute("contenteditable");
        status.innerHTML = "<span contenteditable></span>";
        assert.equal(detectLogin(), undefined);
        status.textContent = "";
        status.setAttribute("formaction", "https://other.example");
        assert.equal(detectLogin(), undefined);
        status.removeAttribute("formaction");
        assert.equal(prepare(detectLogin()!, true)!({ username: "test" }), "filled");
    });

    it("retains username support on a labeled username or email login without allowing free text", () => {
        document.body.innerHTML = `<form method="post"><h1>Log in to Example</h1>
            <label>Username or Email<input name="username"></label><button>Log in</button></form>`;
        const username = document.querySelector("input")!;
        username.focus();
        assert.deepEqual(detectLogin(), { username });
        assert.equal(allowsText(detectLogin()!), false);
        assert.equal(prepare(detectLogin()!, true)!({ username: "handle" }), "filled");
        username.after(document.createElement("textarea"));
        assert.equal(detectLogin(), undefined);
    });

    it("rejects unrelated forms, hidden or distant prompts and competing controls on email-first pages", () => {
        const form = '<form><input type="email"><button>Continue</button></form>';
        for (const markup of [
            form,
            `<h1 hidden>Sign in</h1>${form}`,
            `<h1 style="display:none">Sign in</h1>${form}`,
            `<h1>Sign in</h1><section>${form}</section>`,
            `<h1>Log in</h1><div><h2>Newsletter</h2>${form}</div>`,
            `<h1>Log in</h1><form><input name="q"></form>${form}`,
            `<h1>Sign up</h1><p><a href="/login">Sign in</a></p>${form}`,
            `<h1>Sign in to reset your password</h1>${form}`,
            `<h1>Sign in</h1>${form.replace("<form>", '<form id="checkout">')}`,
            `<h1>Sign in</h1>${form.replace("<form>", '<form action="https://other.example">')}`,
            `<h1>Sign in</h1>${form.replace("<button>", '<button formaction="https://other.example">')}`,
            `<h1>Sign in</h1>${form.replace("<button>", '<input autocomplete="one-time-code" hidden><button>')}`,
            `<h1>Sign in</h1>${form.replace(
                "<button>",
                '<input type="password" autocomplete="new-password" hidden><button>'
            )}`,
            `<h1>Sign in</h1>${form.replace("<button>", '<textarea style="display:none"></textarea><button>')}`,
            `<h1>Sign in</h1>${form.replace("email", "text")}`,
            `<h1>Sign in</h1>${form.replace("Continue", "Send invitation")}`,
            `<h1>Enter your email</h1><a>Back to login</a>${form}`,
            `<h1>Enter your email</h1>${form.replace("Continue", "Continue with email")}`,
            `<h1>Reset password</h1><a>Back to login</a>${form.replace("Continue", "Continue with email")}`,
        ]) {
            document.body.innerHTML = `<main>${markup}</main>`;
            assert.equal(detectLogin(), undefined, markup);
        }
        document.body.innerHTML = `<main><h1>Sign in</h1>${form}</main>`;
        const stale = prepare(detectLogin()!, true)!;
        document.querySelector("h1")!.textContent = "Create an account";
        assert.equal(stale({ username: "test@example.com" }), "changed");
    });

    it("rechecks collapsed password steps and never offers their hidden controls", () => {
        for (const style of ["display:none", "visibility:hidden", "position:absolute;overflow:hidden"]) {
            document.body.innerHTML = `<main><h1>Log in</h1><form><input type="email" name="email">
                <div style="${style}" aria-hidden="true"><input type="password" autocomplete="current-password" tabindex="-1"></div>
                <button>Continue</button></form></main>`;
            const [username, password] = Array.from(document.querySelectorAll("input"));
            const wrapper = password.parentElement!;
            const box = wrapper.getBoundingClientRect();
            const height = style.startsWith("position") ? 1 : 0;
            wrapper.getBoundingClientRect = () => ({ ...box, height, width: 1 });
            assert.deepEqual(detectLogin(), { username }, style);
            assert.equal(detectLogin(password), undefined);
            const fill = () => prepare(detectLogin()!, true)!;
            const values = { username: "test@example.com" };
            assert.equal(fill()(values), "filled");
            assert.equal(password.value, "");
            const stale = fill();
            password.value = "occupied";
            assert.equal(stale({ username: "other@example.com" }), "changed");
            password.value = "";
            const expanding = fill();
            wrapper.removeAttribute("style");
            wrapper.removeAttribute("aria-hidden");
            assert.deepEqual(detectLogin(), { username, password });
            assert.equal(expanding({ username: "other@example.com" }), "changed");
        }
    });

    it("only releases an email for joint access steps, even with selectors and a concealed password", () => {
        for (const [title, action] of [
            ["Sign up or log in", "Continue with email"],
            ["Enter your email to sign in or join", "Continue"],
            ["Gib deine E-Mail-Adresse ein, um dich anzumelden oder zu registrieren", "Weiter"],
            ["Gib deine E-Mail-Adresse ein, um dich zu registrieren oder anzumelden.", "Weiter"],
            ["Your email address", "Log in or register"],
        ]) {
            document.body.innerHTML = `<main><form method="post"><h1>${title}</h1>
                <select name="country"><option>DE</option></select>
                <input type="email" name="email">
                <input type="password" name="unused" autocomplete="off" hidden>
                <button>${action}</button></form></main>`;
            const [username, password] = Array.from(document.querySelectorAll("input"));
            const select = document.querySelector("select")!;
            username.focus();
            const targets = detectLogin()!;
            assert.deepEqual(targets, { username }, title);
            assert.equal(allowsText(targets), false);
            assert.equal(detectLogin(password), undefined);
            const fill = () => prepare(targets, true)!;
            assert.equal(fill()({ username: "handle" }), "changed");
            assert.equal(fill()({ username: "test@example.com", password: "secret" }), "changed");
            const stale = fill();
            select.name = "account";
            assert.equal(stale({ username: "test@example.com" }), "changed");
            select.name = "country";
            const changed = fill();
            password.value = "entered";
            assert.equal(changed({ username: "test@example.com" }), "changed");
            password.value = "";
            assert.equal(fill()({ username: "test@example.com" }), "filled");
            assert.equal(password.value, "");
            assert.equal(select.value, "DE");
        }
    });

    it("requires a concealed row as well as an offscreen password", () => {
        document.body.innerHTML =
            '<main><h1>Sign in</h1><form><input type="email"><div style="opacity:0"><input type="password"></div><button>Next</button></form></main>';
        const [username, password] = Array.from(document.querySelectorAll("input"));
        const wrapper = password.parentElement!;
        const box = password.getBoundingClientRect();
        password.getBoundingClientRect = () => ({ ...box, top: innerHeight + 40 });
        wrapper.getBoundingClientRect = () => ({ ...box, height: 1 });
        assert.deepEqual(detectLogin(), { username });
        password.getBoundingClientRect = () => ({ ...box, left: -500, right: -350 });
        assert.deepEqual(detectLogin(), { username });
        const stale = prepare({ username }, true)!;
        wrapper.style.opacity = "1";
        assert.equal(detectLogin(), undefined);
        assert.equal(stale({ username: "test@example.com" }), "changed");
    });

    it("does not infer an email step merely because the password is unavailable", () => {
        for (const helper of [
            '<input type="password" disabled>',
            '<input type="password" style="visibility:hidden" autocomplete="current-password">',
            '<input type="password" aria-hidden="true">',
            '<input type="password" style="display:none" autocomplete="one-time-code">',
            '<input type="password" style="display:none" autocomplete="current-password" formaction="https://other.example">',
            '<input type="password" style="display:none" autocomplete="current-password" value="entered">',
            '<input type="password" style="display:none" autocomplete="current-password"><input name="mirror" hidden>',
        ]) {
            document.body.innerHTML = `<main><h1>Log in</h1><form><input type="email">${helper}<button>Next</button></form></main>`;
            assert.equal(detectLogin(), undefined, helper);
        }
    });

    it("only ignores empty, display-none CAPTCHA responses on an email step", () => {
        document.body.innerHTML = `<main><h1>Sign in</h1><form><input id="email" placeholder="Email address or Username">
            <textarea name="g-recaptcha-response" style="display:none"></textarea>
            <textarea name="h-captcha-response" style="display:none"></textarea><button>Continue</button></form></main>`;
        const username = document.querySelector("input")!;
        assert.deepEqual(detectLogin(), { username });
        for (const area of Array.from(document.querySelectorAll("textarea"))) {
            const stale = prepare(detectLogin()!, true)!;
            area.value = "occupied";
            assert.equal(stale({ username: "test@example.com" }), "changed");
            area.value = "";
            area.style.display = "block";
            assert.equal(detectLogin(), undefined);
            area.style.display = "none";
            area.setAttribute("formaction", "https://other.example/");
            assert.equal(detectLogin(), undefined);
            area.removeAttribute("formaction");
        }
    });

    it("keeps inferred identifiers out of lookalikes, including login pages declaring a new password", () => {
        for (const markup of [
            '<label>Email<input name="email" autocomplete="email"></label><button>Sign up</button>',
            '<label>Enter your email<input name="email" autocomplete="email"></label><button>Continue</button>',
            '<label>Phone or email<input id="phone-or-email" autocomplete="tel-national"></label><button>Continue</button>',
            '<h1>Log in</h1><label>Phone or email<input id="phone-or-email" autocomplete="cc-number"></label><button>Continue</button>',
            '<label>Enter your email<input type="tel" name="email" autocomplete="email"></label><button>Sign up or sign in</button>',
            '<h1>Log in</h1><input name="username" autocomplete="webauthn"><input type="password" autocomplete="new-password"><button>Log in</button>',
            '<label>Username<input name="username"></label><input type="password" style="display:none"><button name="signin">Next</button>',
            '<input type="email" autocomplete="username"><input type="password"><input name="captcha" autocomplete="off" style="display:none">',
        ]) {
            document.body.innerHTML = `<form>${markup}</form>`;
            assert.equal(detectLogin(), undefined, markup);
        }
    });

    it("validates the outer form of a shadow email input at detection and again at fill time", () => {
        document.body.innerHTML =
            '<form action="/signin" method="post"><email-field></email-field><button>Sign in</button></form>';
        const form = document.querySelector("form")!;
        const host = form.firstElementChild!;
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = '<label>Email address<input name="email" autocomplete="email"></label>';
        const username = root.querySelector("input")!;
        username.getBoundingClientRect = () => ({ left: 0, top: 0, width: 140, height: 32 } as DOMRect);
        document.elementFromPoint = () => host;
        root.elementFromPoint = () => username;
        assert.deepEqual(detectLogin(), { username });
        const write = prepare(detectLogin()!, true)!;
        form.action = "https://other.example";
        assert.equal(detectLogin(), undefined);
        assert.equal(write({ username: "test@example.com" }), "changed");
        form.action = "/signin";
        host.setAttribute("disabled", "");
        assert.equal(detectLogin(), undefined);
        host.removeAttribute("disabled");
        form.querySelector("button")!.setAttribute("formaction", "https://other.example");
        assert.equal(detectLogin(), undefined);
        form.querySelector("button")!.removeAttribute("formaction");
        form.insertAdjacentHTML("beforeend", '<input type="password">');
        assert.equal(detectLogin(), undefined, "a password outside the component cannot turn it into a pair");
    });

    it("allows a zero blur on the wrapper but blocks real blur and chained filters", () => {
        document.body.innerHTML =
            '<form><input name="email" type="email"><div style="filter:blur(0px)"><input type="password"></div></form>';
        const [username, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username, password });
        const stale = prepare(detectLogin()!, true)!;
        for (const filter of ["blur(1px)", "blur(0px) opacity(0)", "opacity(1)"]) {
            password.parentElement!.style.filter = filter;
            assert.equal(detectLogin(), undefined);
            assert.equal(stale({ username: "name", password: "secret" }), "changed");
            assert.equal(username.value, "");
        }
    });
    it("accepts only an identity opacity filter on a visible input and rechecks it before writing", () => {
        document.body.innerHTML = '<form><input type="email" autocomplete="username"></form>';
        const user = document.querySelector("input")!;
        for (const filter of ["opacity(0)", "opacity(0.9)", "opacity(1) blur(4px)", "blur(1px)"]) {
            user.style.filter = filter;
            assert.equal(detectLogin(), undefined);
        }
        user.style.filter = "opacity(1)";
        assert.deepEqual(detectLogin(), { username: user });
        const write = prepare(detectLogin()!, true)!;
        user.style.filter = "opacity(0)";
        assert.equal(write({ username: "test@example.com" }), "changed");
        assert.equal(user.value, "");
        user.style.filter = "opacity(1)";
        user.form!.style.filter = "opacity(0)";
        assert.equal(detectLogin(), undefined);
    });
    it("limits inferred email and phone sign-in steps to an email with corroborating account and password hints", () => {
        for (const [field, helper] of [
            [
                '<input name="userLoginId" autocomplete="email">',
                '<div style="overflow:hidden"><input type="password" name="password" autocomplete="password"></div>',
            ],
            [
                '<input name="account" id="email" autocomplete="off" aria-label="Enter email or phone number">',
                '<div aria-hidden="true"><input type="password" name="password" autocomplete="off" tabindex="-1"></div>',
            ],
        ]) {
            document.body.innerHTML = `<form method="post">${field}${helper}</form>`;
            const [username, password] = Array.from(document.querySelectorAll("input"));
            const wrapper = password.parentElement!;
            const box = wrapper.getBoundingClientRect();
            const rect = password.getBoundingClientRect();
            wrapper.getBoundingClientRect = () => ({ ...box, height: 0 });
            password.getBoundingClientRect = () => ({ ...rect, width: 0, height: 0 });
            username.focus();
            assert.deepEqual(detectLogin(), { username });
            const { messages, disconnect } = observeSidebar();
            assert.equal(messages[0].action, "email");
            assert.equal(messages[0].allowText, undefined);
            disconnect();
            const fill = () => prepare(detectLogin()!, true)!;
            assert.equal(fill()({ username: "plain text" }), "changed");
            assert.equal(fill()({ username: "test@example.com", password: "secret" }), "changed");
            assert.equal(fill()({ username: "test@example.com" }), "filled");
            assert.equal(password.value, "");
            const stale = fill();
            username.name = "contact";
            assert.equal(detectLogin(), undefined);
            assert.equal(stale({ username: "other@example.com" }), "changed");
        }
    });
    it("requires a clear sign-in action before ignoring a registration hint on a username-only step", () => {
        for (const [id, button] of [
            ["signup_email", "Sign in with email"],
            ["username", "Log in/Register"],
        ]) {
            document.body.innerHTML = `<form id="form-login"><input type="email" id="${id}" autocomplete="username webauthn"><button type="submit">${button}</button></form>`;
            const username = document.querySelector("input")!;
            assert.deepEqual(detectLogin(), { username });
            const write = prepare(detectLogin()!, true)!;
            document.querySelector("button")!.textContent = "Register";
            assert.equal(write({ username: "demo@example.com" }), "changed");
            assert.equal(detectLogin(), undefined);
            document.querySelector("button")!.textContent = button;
            username.form!.insertAdjacentHTML("beforeend", '<input type="password" autocomplete="current-password">');
            assert.equal(detectLogin(), undefined);
        }
    });
    it("rejects ambiguous helpers and keeps reset, payment and registration forms blocked", () => {
        for (const markup of [
            '<input type="email" autocomplete="username"><input type="password" autocomplete="new-password" style="opacity:0;position:absolute">',
            '<input name="account" id="email" autocomplete="off"><input type="password" style="display:none">',
            '<input autocomplete="email"><input type="password" style="display:none">',
            '<input autocomplete="username"><input type="password" style="opacity:0">',
            '<input autocomplete="username"><input type="password" style="position:absolute;opacity:0" autocomplete="one-time-code">',
            '<input autocomplete="username"><input type="password" style="position:fixed;opacity:0" autocomplete="cc-number">',
            '<input autocomplete="username"><input type="password" style="position:fixed;opacity:0" formaction="https://other.example">',
            '<input autocomplete="username"><input type="password" disabled>',
            '<input id="signup_email" autocomplete="username"><button>Continue</button>',
            '<input id="signup_email" autocomplete="username"><input type="submit" value="Register">',
            '<input id="reset" autocomplete="username"><button>Sign in</button>',
            '<input id="subscribe" autocomplete="username"><button>Sign in</button>',
        ]) {
            document.body.innerHTML = `<form>${markup}</form>`;
            assert.equal(detectLogin(), undefined, markup);
        }
        document.body.innerHTML =
            '<form><input autocomplete="username"><input type="password" autocomplete="current-password"></form>';
        const password = document.querySelectorAll("input")[1];
        const rect = password.getBoundingClientRect();
        password.getBoundingClientRect = () => ({ ...rect, top: innerHeight + 100 });
        assert.equal(detectLogin(), undefined);
        password.getBoundingClientRect = () => rect;
        document.elementFromPoint = (_, y) => (y < 40 ? document.querySelector("input") : document.body);
        assert.equal(detectLogin(), undefined);
    });
    it("recognizes an explicit username on Docker-style POST steps with an unnamed disabled-autocomplete helper", () => {
        document.body.innerHTML = `<form method="post">
        <input type="text" name="username" autocomplete="email">
        <input type="password" autocomplete="off" style="display:none">
        <button type="submit">Continue</button></form>`;
        const [username, helper] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username });
        const stale = prepare(detectLogin()!, true)!;
        helper.name = "password";
        assert.equal(detectLogin(), undefined);
        assert.equal(stale({ username: "demo" }), "changed");
        helper.name = "";
        assert.equal(prepare(detectLogin()!, true)!({ username: "demo" }), "filled");
        assert.equal(helper.value, "");
        username.form!.method = "get";
        assert.equal(detectLogin(), undefined);
    });
    it("accepts a Figma-style login next to a reset link without treating it as a reset form", () => {
        document.body.innerHTML = `<form id="auth-view-page"><button type="button">Continue with Google</button>
        <input type="email" name="email" autocomplete="username">
        <input type="password" name="password" autocomplete="current-password">
        <button type="submit">Log in</button><a href="#">Reset password</a></form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username, password });
    });
    it("requires an explicit login submitter to separate a recovery link from an unmarked password label", () => {
        document.body.innerHTML =
            '<form><input type="email"><label>Password <a href="/forgot">Forgot your password?</a><input type="password" autocomplete="off"></label><button>Login</button></form>';
        const targets = detectLogin()!;
        assert.ok(targets.password);
        const stale = prepare(targets, true)!;
        document.querySelector("button")!.textContent = "Continue";
        assert.equal(detectLogin(), undefined);
        assert.equal(stale({ username: "test@example.com", password: "secret" }), "changed");
    });
    it("distinguishes a linked recovery action inside a current-password label from a recovery form", () => {
        document.body.innerHTML = `<form>
            <input type="email" name="email" autocomplete="username email">
            <label for="old-password"><span>Password</span><a href="/forgot">Forgot your password?</a></label>
            <div style="filter:blur(0px)"><input id="old-password" type="password" autocomplete="current-password"></div>
            <button type="button">Sign in</button></form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username, password });
        const stale = prepare(detectLogin()!, true)!;
        const link = document.querySelector("a")!;
        link.removeAttribute("href");
        assert.equal(detectLogin(), undefined);
        assert.equal(stale({ username: "test@example.com", password: "secret" }), "changed");
        link.href = "/forgot";
        password.form!.action = "/reset-password";
        assert.equal(detectLogin(), undefined);
        password.form!.removeAttribute("action");
        password.autocomplete = "new-password";
        assert.equal(detectLogin(), undefined);
    });
    it("recognizes Adobe's email step without targeting the one-pixel password helper", () => {
        document.body.innerHTML = `<form id="EmailForm">
            <input type="email" name="username" autocomplete="email webauthn" aria-label="Email address or mobile phone number">
            <div style="visibility:hidden;overflow:hidden;height:1px">
                <input type="password" name="passwd" autocomplete="current-password" aria-hidden="true" tabindex="-1">
            </div>
            <button type="submit">Continue</button>
        </form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        const wrapper = password.parentElement!;
        const rect = wrapper.getBoundingClientRect();
        wrapper.getBoundingClientRect = () => ({ ...rect, height: 1 });
        username.focus();
        assert.deepEqual(detectLogin(), { username });
        assert.equal(detectLogin(password), undefined);
        const { messages, disconnect } = observeSidebar();
        assert.equal(messages[0].action, "email");
        disconnect();
        const fill = () => prepare(detectLogin(username)!, true, username)!;
        const values = { username: "test@example.com" };
        assert.equal(fill()({ username: "not-an-email" }), "changed");
        const stale = fill();
        wrapper.getBoundingClientRect = () => rect;
        assert.equal(stale(values), "changed");
        wrapper.getBoundingClientRect = () => ({ ...rect, height: 1 });
        username.name = "contact";
        assert.equal(detectLogin(), undefined);
        username.name = "username";
        assert.equal(fill()(values), "filled");
        assert.equal(username.value, values.username);
        assert.equal(password.value, "");
    });
    it("recognizes Amazon's username step and invalidates the selection if its password hint changes", () => {
        document.body.innerHTML = `<form method="post" action="/ax/claim">
            <select style="display:none" aria-label="Country/region code"></select>
            <input type="text" name="email" inputmode="email" autocomplete="username webauthn">
            <input type="password" name="password" style="display:none;visibility:hidden">
            <input type="submit" value="Continue">
        </form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username });
        assert.equal(detectLogin(password), undefined);
        assert.equal(prepare({ password }), undefined);
        const { messages, disconnect } = observeSidebar();
        assert.equal(messages[0].action, "username");
        disconnect();
        const values = { username: "test@example.com" };
        const fill = () => prepare(detectLogin(username)!, true, username)!;
        const stale = fill();
        password.style.cssText = "";
        assert.equal(stale(values), "changed");
        password.style.display = "none";
        password.value = "existing";
        assert.equal(detectLogin(), undefined);
        password.value = "";
        password.autocomplete = "new-password";
        assert.equal(detectLogin(), undefined);
        password.removeAttribute("autocomplete");
        username.removeAttribute("autocomplete");
        assert.equal(detectLogin(), undefined);
        username.setAttribute("autocomplete", "username webauthn");
        assert.equal(fill()(values), "filled");
        assert.equal(username.value, values.username);
        assert.equal(password.value, "");
    });
    it("offers only an email on Dropbox's step with a display-none password hint", () => {
        document.body.innerHTML = `<form method="post">
            <input type="email" name="susi_email" autocomplete="username webauthn">
            <input type="password" name="autofill-password" style="display:none">
            <button type="submit">Continue</button>
        </form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        assert.deepEqual(detectLogin(), { username });
        username.focus();
        const { messages, target, disconnect } = observeSidebar();
        assert.equal(messages[0].action, "email");
        assert.equal(messages[0].allowText, undefined);
        const write = target.claim(messages[0].token)!.write;
        const values = { username: "test@example.com" };
        assert.equal(write({ ...values, password: "secret" }), "changed");
        assert.equal(write({ username: "handle" }), "changed");
        password.setAttribute("formaction", "https://other.example");
        assert.equal(write(values), "changed");
        password.removeAttribute("formaction");
        assert.equal(write(values), "filled");
        assert.equal(username.value, values.username);
        assert.equal(password.value, "");
        disconnect();
    });
    it("offers a Discord-style login with an omitted method without submitting or modifying the form", () => {
        document.body.innerHTML = `<form>
            <input name="email" autocomplete="username webauthn">
            <input type="password" name="password" autocomplete="current-password">
            <button type="submit">Log In</button>
        </form>`;
        const [username, password] = Array.from(document.querySelectorAll("input"));
        username.focus();
        const form = username.form!;
        const original = form.outerHTML;
        document.addEventListener("submit", () => assert.fail("submitted"));
        assert.deepEqual(detectLogin(username), { username, password });
        assert.deepEqual(detectLogin(password), { username, password });
        assert.ok(prepare({ password }));
        const { target, messages, disconnect } = observeSidebar();
        assert.equal(messages[0].action, "login");
        assert.equal(messages[0].allowText, undefined);
        const choice = target.claim(messages[0].token)!;
        assert.equal(choice.write({ username: "test@example.com", password: "secret" }), "filled");
        assert.equal(username.value, "test@example.com");
        assert.equal(password.value, "secret");
        assert.equal(form.outerHTML, original);
        disconnect();
    });
    it("invalidates a pending fill when the same input switches between username and email", () => {
        document.body.innerHTML =
            '<form><h1>Log in</h1><input name="username" placeholder="Username"><button>Next</button></form>';
        const username = document.querySelector("input")!;
        for (const [label, step] of [
            ["Email", "email"],
            ["Username", "username"],
        ]) {
            const write = prepare(detectLogin(username)!, true, username)!;
            assert.ok(write.unchanged());
            username.placeholder = label;
            assert.deepEqual(resolveLogin(username), { step, targets: { username } });
            assert.ok(!write.unchanged());
            assert.equal(write({ username: "test@example.com" }), "changed");
            assert.equal(username.value, "");
        }
    });
    it("rechecks the original email step when the form changes while the picker is open", () => {
        document.body.innerHTML = '<form><input type="email" name="user" autocomplete="username"></form>';
        const username = document.querySelector("input")!;
        const form = username.form!;
        const values = { username: "test@example.com" };
        for (const change of [
            () => form.setAttribute("action", "/signin"),
            () => form.setAttribute("method", "get"),
            () => username.setAttribute("multiple", ""),
            () => form.insertAdjacentHTML("beforeend", '<button formaction="https://other.example">Continue</button>'),
            () => form.insertAdjacentHTML("beforeend", '<input type="password">'),
        ]) {
            const fill = prepare(detectLogin()!, true)!;
            change();
            assert.equal(fill(values), "changed");
            form.removeAttribute("action");
            form.removeAttribute("method");
            username.removeAttribute("multiple");
            form.replaceChildren(username);
        }
        form.method = "post";
        const fill = prepare({ username }, true)!;
        form.removeAttribute("method");
        assert.equal(fill(values), "changed");
        assert.equal(username.value, "");
    });
    it("recognizes split login steps independently of the submission method", () => {
        for (const [attributes, role] of [
            ['type="email"', "username"],
            ['type="email" autocomplete="email"', "username"],
            ['type="email" autocomplete="username" multiple', ""],
            ['type="email" autocomplete="username one-time-code"', ""],
            ['type="text" autocomplete="username"', "username"],
            ['type="password" autocomplete="current-password"', "password"],
            ['type="tel" autocomplete="one-time-code"', "totp"],
        ]) {
            document.body.innerHTML = `<form><input name="user" ${attributes}><button>Sign in</button></form>`;
            assert.equal(Object.keys(detectLogin() || {}).join(), role, attributes);
        }
    });
    it("rejects unsafe destinations and ambiguous fields even on an explicit email sign-in step", () => {
        for (const [form, extra] of [
            ['action="https://other.example"', ""],
            ['action="http://example.com"', ""],
            ["", '<button formaction="https://other.example">Continue</button>'],
            ["", '<input name="account" autocomplete="username">'],
            ["", '<input type="search">'],
            ["", '<textarea name="message"></textarea>'],
            ["", "<button>Register</button>"],
        ]) {
            document.body.innerHTML = `<form ${form}>
                <input type="email" name="username" autocomplete="username webauthn">
                ${extra}</form>`;
            assert.equal(detectLogin(), undefined, form || extra);
        }
    });
    it("discovers late open shadow forms and stops at an obscured host", () => {
        document.body.innerHTML = "<div></div>";
        const host = document.querySelector("div")!;
        const root = host.attachShadow({ mode: "open" });
        assert.equal(detectLogin(), undefined);
        root.innerHTML = '<form><input><input type="password"></form>';
        const inputs = root.querySelectorAll("input");
        document.elementFromPoint = () => host;
        inputs.forEach(
            (input, i) =>
                (input.getBoundingClientRect = () => ({ left: 0, top: i * 40, width: 140, height: 32 } as DOMRect))
        );
        root.elementFromPoint = (_, y) => inputs[Math.floor(y / 40)];
        assert.equal(detectLogin()?.password, inputs[1]);
        document.elementFromPoint = () => document.body;
        assert.equal(detectLogin(), undefined);
    });
    it("rechecks the original field, form and visibility at the time of writing", () => {
        const input = document.querySelector("input")!;
        for (const change of [
            () => (input.readOnly = true),
            () => (input.disabled = true),
            () => (input.type = "text"),
            () => (input.autocomplete = "new-password"),
            () => (input.form!.action = "https://other.example"),
            () => (input.form!.hidden = true),
            () => input.replaceWith(input.cloneNode()),
        ]) {
            const write = prepare({ password: input });
            assert.ok(write);
            change();
            assert.equal(write({ password: "secret" }), "changed");
            assert.equal(input.value, "");
            input.readOnly = input.disabled = false;
            input.type = "password";
            input.removeAttribute("autocomplete");
            document.querySelector("form")!.removeAttribute("action");
            document.querySelector("form")!.hidden = false;
        }
    });
});
