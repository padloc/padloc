import { strict as assert } from "assert";
import { readFileSync } from "fs";
import { resolve } from "path";
import { JSDOM } from "jsdom";
import jsQR from "jsqr";
import sharp from "sharp";
import { loginPair, loginOrigin } from "@padloc/core/src/credential-selection";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { parseSetup } from "../src/lib/autofill/totp-setup";
import { loginOptions } from "../src/lib/autofill/options";
import {
    allowsManualIdentifier as allowsText,
    detectLogin,
    supportsPasskeyAutofill,
} from "../src/content/autofill/dom";
import { prepare } from "../src/content/autofill/write";
import { loginDocument } from "./login-document";

describe("Harbor sign-in demo", () => {
    const load = (file: string) => readFileSync(resolve(__dirname, "../../server/scripts/passkey-demo", file), "utf8");

    it("decodes the rendered QR to the same test key and limits HTTP setup to Harbor", async () => {
        const { window } = new JSDOM(load("index.html"));
        const previous = process.env.PL_EXTENSION_HARBOR;
        try {
            const svg = window.document.querySelector("#setup-qr")!.outerHTML;
            const data = await sharp(Buffer.from(svg)).resize(540, 540).ensureAlpha().raw().toBuffer();
            const uri = jsQR(new Uint8ClampedArray(data), 540, 540)!.data;
            const key = window.document.querySelector("#test-key")!.textContent!.trim();
            const origin = "http://localhost:3219";
            process.env.PL_EXTENSION_HARBOR = "0";
            assert.equal(parseSetup(uri, false, origin), undefined);
            process.env.PL_EXTENSION_HARBOR = "1";
            assert.deepEqual(parseSetup(uri, false, origin), { secret: key, account: "Demo" });
            assert.equal(parseSetup(uri.replace(key, "JBSWY3DPEHPK3PXP"), false, origin), undefined);
            assert.equal(parseSetup(uri, false, "http://localhost:3220"), undefined);
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_HARBOR;
            else process.env.PL_EXTENSION_HARBOR = previous;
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

describe("Harbor test build", () => {
    const currentDocument = loginDocument();
    it("restricts HTTP login fills to the local Harbor form and its exact saved URL", () => {
        const previous = process.env.PL_EXTENSION_HARBOR;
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
            const dom = currentDocument();
            dom.reconfigure({ url: origin + "/" });
            document.body.innerHTML = readFileSync(
                resolve(__dirname, "../../server/scripts/passkey-demo/index.html"),
                "utf8"
            );
            const [user, password] = Array.from(document.querySelectorAll("input"));
            user.disabled = password.disabled = false;
            process.env.PL_EXTENSION_HARBOR = "0";
            assert.equal(detectLogin(user), undefined);
            assert.deepEqual(loginOptions(item, origin, "login"), []);
            process.env.PL_EXTENSION_HARBOR = "1";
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
            if (previous === undefined) delete process.env.PL_EXTENSION_HARBOR;
            else process.env.PL_EXTENSION_HARBOR = previous;
        }
    });
});
