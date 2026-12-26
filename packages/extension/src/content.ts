import { observeConditional } from "./passkeys/conditional";
import { installInlineLauncher } from "./autofill/inline";
import browser, { Runtime } from "webextension-polyfill";
import { SidebarTarget, loginStep, focusedRole, allowsText } from "./autofill/sidebar-target";
import { prepare, detectLogin } from "./autofill/dom";
import { fieldPort, sidebarPath, fillPort, lifetime, Role } from "./autofill/protocol";

function install() {
    const launcher = installInlineLauncher();
    const sidebar = new SidebarTarget();
    if (process.env.PL_EXTENSION_BROWSER !== "safari") {
        browser.runtime.onConnect.addListener((port) => {
            if (port.name !== fieldPort) return;
            const sender = port.sender;
            if (
                sender?.id !== browser.runtime.id ||
                sender.tab ||
                sender.url?.split("#")[0] !== browser.runtime.getURL(sidebarPath)
            ) {
                port.disconnect();
                return;
            }
            sidebar.watch(port);
        });
    }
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
        const panel = data.sidebarToken ? sidebar.claim(data.sidebarToken) : undefined;
        if (data.sidebarToken && (!panel || data.role || data.inlineToken)) return Promise.resolve(false);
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
        const targets = role ? { [role]: context!.input } : panel?.targets || inline?.targets || detectLogin();
        const write = panel?.write || (targets && prepare(targets, !role, inline?.field, inline?.approved));
        context = undefined;
        if (!targets || !write) return Promise.resolve(false);
        const port = browser.runtime.connect({ name: fillPort + data.token });
        const action = loginStep(targets);
        const user = targets?.username;
        const eligible = () =>
            user &&
            /(?:^|\s)webauthn\s*$/i.test(user.getAttribute("autocomplete") || "") &&
            detectLogin()?.username === user;
        const pending = !role && !panel && eligible() ? conditional.pending : undefined;
        port.postMessage({
            action,
            focused: focusedRole(targets),
            allowText: !role && !inline && allowsText(targets),
            request: pending?.request,
        });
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
                (!panel || (!msg.assertion && panel.valid())) &&
                (!msg.manualText || (!inline && !role && allowsText(targets))) &&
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
