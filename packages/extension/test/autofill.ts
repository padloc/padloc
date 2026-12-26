import { strict as assert } from "assert";
import { JSDOM } from "jsdom";
import { loginOrigin } from "@padloc/core/src/autofill";
import { prepare, detectLogin } from "../src/autofill/dom";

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
});

describe("autofill document", () => {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    let dom: JSDOM;
    beforeEach(() => {
        dom = new JSDOM('<form><input type="password"></form>', { url: "https://example.com/login" });
        for (const key of [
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
    it("fills one pair, never submits and stops if the username event replaces the password", () => {
        document.body.innerHTML = '<form><input type="email"><input type="password"></form>';
        const targets = detectLogin()!;
        let events = 0;
        document.addEventListener("input", () => events++);
        document.addEventListener("submit", () => assert.fail("submitted"));
        const values = { username: "test@example.com", password: "secret" };
        assert.equal(prepare(targets)!(values), "filled");
        assert.equal(events, 2);
        targets.username!.value = "other";
        targets.password!.value = "";
        assert.equal(prepare(targets)!(values), "changed");
        assert.equal(targets.password!.value, "");
        targets.username!.value = "";
        targets.username!.addEventListener("input", () => targets.password!.replaceWith(targets.password!.cloneNode()));
        assert.equal(prepare(targets)!(values), "partial");
        assert.equal(targets.password!.value, "");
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
