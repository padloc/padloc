import { observeConditional } from "./passkeys/conditional";
import { installInlineLauncher } from "./autofill/inline";
import browser, { Runtime } from "webextension-polyfill";
import { prepare, detectLogin, isImplicitEmailStep } from "./autofill/dom";
import { fillPort, lifetime, LoginStep, Role } from "./autofill/protocol";

function install() {
    const launcher = installInlineLauncher();
    let context: { input: HTMLInputElement; until: number; url: string } | undefined;
    window.addEventListener(
        "contextmenu",
        (event) => {
            const target = event.composedPath()[0];
            context =
                event.isTrusted && target instanceof HTMLInputElement
                    ? { input: target, until: Date.now() + lifetime, url: location.href }
                    : undefined;
        },
        true
    );

    let cancel: (() => void) | undefined;
    const conditional = observeConditional(() => cancel?.());
    window.addEventListener(
        "pagehide",
        () => {
            context = undefined;
            cancel?.();
        },
        true
    );
    browser.runtime.onMessage.addListener((data: any, sender: Runtime.MessageSender) => {
        if (
            sender.id !== browser.runtime.id ||
            sender.tab ||
            data?.type !== "prepareFill" ||
            typeof data.token !== "string"
        )
            return;
        const inline = data.inlineToken ? launcher.claim(data.inlineToken) : undefined;
        if (data.inlineToken && (!inline || data.role)) return Promise.resolve(false);
        if (!inline) launcher.dismiss();
        cancel?.();
        const url = location.href;
        const current = () =>
            document.visibilityState === "visible" && location.href === url && self.origin === location.origin;
        if (!current()) return Promise.resolve(false);
        const role: Role | undefined = data.role;
        if (role && (!context || context.url !== url || Date.now() >= context.until)) return Promise.resolve(false);
        const targets = role ? { [role]: context!.input } : inline?.targets || detectLogin();
        const write = targets && prepare(targets, !role, inline?.field, inline?.approved);
        context = undefined;
        if (!write) return Promise.resolve(false);
        const port = browser.runtime.connect({ name: fillPort + data.token });
        const action: LoginStep =
            targets?.username && targets?.password
                ? "login"
                : targets?.username && isImplicitEmailStep(targets.username)
                ? "email"
                : targets?.username
                ? "username"
                : targets?.password
                ? "password"
                : "totp";
        const user = targets?.username;
        const eligible = () =>
            user &&
            /(?:^|\s)webauthn\s*$/i.test(user.getAttribute("autocomplete") || "") &&
            detectLogin()?.username === user;
        const pending = !role && eligible() ? conditional.pending : undefined;
        port.postMessage({ action, request: pending?.request });
        const until = Date.now() + lifetime;
        const close = () => {
            cleanup();
            port.disconnect();
        };
        const timer = setTimeout(close, lifetime);
        const cleanup = () => {
            clearTimeout(timer);
            if (cancel === close) cancel = undefined;
        };
        cancel = close;
        port.onDisconnect.addListener(cleanup);
        port.onMessage.addListener((msg: any) => {
            if (cancel !== close) return;
            cleanup();
            const valid =
                current() &&
                (!inline || (!msg.assertion && inline.approved())) &&
                Date.now() < Math.min(until, msg.expires);
            const result = !valid
                ? "changed"
                : msg.assertion
                ? pending && eligible() && conditional.complete(pending, msg.assertion)
                    ? "filled"
                    : "changed"
                : write(msg.values, msg.only);
            port.postMessage(result);
        });
        return Promise.resolve(true);
    });
}

if (window === window.top && location.protocol === "https:" && self.isSecureContext) install();
