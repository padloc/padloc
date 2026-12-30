import { strict as assert } from "assert";
import { emailFirstFixtures, loginFixtures } from "./login-fixtures";
import { loginDocument, observeSidebar } from "./login-document";
import { launcherPlacement } from "../src/content/autofill/placement";
import { recognize } from "../src/content/autofill/detection";
import { observeLogin } from "../src/content/autofill/detection/observe";
import { classifyLogin } from "../src/content/autofill/detection/intent";
import { prepare } from "../src/content/autofill/write";
import {
    allowsManualIdentifier as allowsText,
    detectLogin,
    resolveLogin,
    scanLoginForms,
    supportsPasskeyAutofill,
} from "../src/content/autofill/dom";

describe("login form detection", () => {
    loginDocument();

    it("rejects a recognized pair if the destination or either control is unsafe", () => {
        document.body.innerHTML =
            '<form action="https://elsewhere.test/"><input autocomplete="username"><input type="password"></form>';
        const inputs = Array.from(document.querySelectorAll("input"));
        const proposal = recognize(inputs);
        if ("reason" in proposal) assert.fail(proposal.reason);
        assert.equal(proposal.step, "login");
        assert.equal(proposal.first, inputs[0]);
        assert.equal(proposal.second, inputs[1]);
        assert.deepEqual([...scanLoginForms()], [{ reason: "unsafe-destination" }]);
        inputs[0].form!.action = "/";
        inputs[1].readOnly = true;
        assert.deepEqual([...scanLoginForms()], [{ reason: "unavailable-field" }]);
        assert.equal(prepare({ username: inputs[0], password: inputs[1] }, true), undefined);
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
