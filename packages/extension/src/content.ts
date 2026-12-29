import { passkeyDemoOrigin, ceremonyTimeout } from "./passkeys/protocol";
import { observeConditional } from "./passkeys/conditional";
import { ShortcutTarget } from "./autofill/shortcut";
import { installInlineLauncher } from "./autofill/inline";
import browser, { Runtime } from "webextension-polyfill";
import { SidebarTarget, loginStep, focusedRole, allowsText } from "./autofill/sidebar-target";
import { InputHighlight } from "./autofill/highlight";
import { prepare, detectLogin, supportsPasskeyAutofill } from "./autofill/dom";
import { fieldPort, sidebarPath, fillPort, lifetime, Role } from "./autofill/protocol";
import { locateFrame, watchFrame, verifyVisible, observeFrames } from "./autofill/frame-visibility";

const embedded = window !== window.top;
function install(demo: boolean) {
    if (!embedded && process.env.PL_EXTENSION_BROWSER === "chromium") observeFrames();
    let locate: ((token: string, nonce: string) => number[][] | undefined) | undefined;
    const sidebar = new SidebarTarget();
    const shortcuts = new ShortcutTarget();
    const launcher = installInlineLauncher(sidebar, shortcuts);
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
    const conditional = embedded
        ? undefined
        : observeConditional(
              () => cancel?.(),
              (request) => sidebar.setRequest(request)
          );
    window.addEventListener(
        "pagehide",
        () => {
            context = undefined;
            cancel?.();
        },
        true
    );
    browser.runtime.onMessage.addListener((data: any, sender: Runtime.MessageSender) => {
        if (sender.id !== browser.runtime.id || sender.tab) return;
        if (!embedded && data?.type === "watchFrame") return Promise.resolve(watchFrame(data.nonce, data.origin));
        if (!embedded && data?.type === "verifyFrame") return verifyVisible(data.nonce, data.points);
        if (embedded && data?.type === "locateFrame") return Promise.resolve(locate?.(data.token, data.nonce));
        if (
            embedded &&
            (data?.role || data?.shortcutToken || data?.type === "readTotpSetup" || data?.type === "confirmTotpSetup")
        )
            return;
        if (data?.type === "readTotpSetup" || data?.type === "confirmTotpSetup") {
            const view = sender.url?.split("#")[0];
            if (view !== browser.runtime.getURL("popup.html") && view !== browser.runtime.getURL(sidebarPath)) return;
            if (demo && !passkeyDemoOrigin(location.href)) return;
            return Promise.resolve(
                data.type === "readTotpSetup"
                    ? launcher.setup.read(data.url)
                    : launcher.setup.confirm(data.url, data.token)
            );
        }
        if (data?.type === "refreshLauncher") return launcher.refresh();
        if (data?.type !== "prepareFill" || typeof data.token !== "string") return;
        if ([data.role, data.shortcutToken, data.sidebarToken, data.inlineToken].filter(Boolean).length > 1)
            return Promise.resolve(false);
        if (demo && (data.role || data.shortcutToken || !passkeyDemoOrigin(location.href)))
            return Promise.resolve(false);
        const inline = data.inlineToken ? launcher.claim(data.inlineToken) : undefined;
        if (data.inlineToken && !inline) return Promise.resolve(false);
        const shortcut = data.shortcutToken ? shortcuts.claim(data.shortcutToken) : undefined;
        if (data.shortcutToken && !shortcut) return Promise.resolve(false);
        const panel = data.sidebarToken ? sidebar.claim(data.sidebarToken) : undefined;
        if (data.sidebarToken && !panel) return Promise.resolve(false);
        if (!inline) launcher.closePicker();
        cancel?.();
        const url = location.href;
        const current = () =>
            document.visibilityState === "visible" && location.href === url && self.origin === location.origin;
        if (!current()) return Promise.resolve(false);
        const role: Role | undefined = data.role;
        if (role && (!context || context.url !== url || Date.now() >= context.until)) return Promise.resolve(false);
        const targets = role
            ? { [role]: context!.input }
            : shortcut?.targets || panel?.targets || inline?.targets || detectLogin();
        const prepared =
            panel?.write || (!shortcut && targets && prepare(targets, !role, inline?.field, inline?.approved));
        const write = shortcut?.write || prepared;
        context = undefined;
        if (!targets || !write) return Promise.resolve(false);
        if (embedded)
            locate = (token, nonce) => (token === data.token && current() ? locateFrame(nonce, targets) : undefined);
        const port = browser.runtime.connect({ name: fillPort + data.token });
        const action = role || loginStep(targets);
        const user = targets?.username;
        const eligible = () => !!user && supportsPasskeyAutofill(user) && detectLogin(inline?.field)?.username === user;
        const pending =
            !role && !shortcut && (!inline || inline.field === user) && eligible() ? conditional?.pending : undefined;
        port.postMessage({
            action,
            documentUrl: url,
            focused: focusedRole(targets),
            allowText: !embedded && !role && !shortcut && !inline && allowsText(targets),
            request: pending?.request,
        });
        const highlight = new InputHighlight();
        const clearHighlight = () => highlight.clear();
        document.addEventListener("visibilitychange", clearHighlight);
        let until = Date.now() + lifetime;
        let verifying = false;
        const close = () => {
            cleanup();
            port.disconnect();
        };
        let timer = setTimeout(close, lifetime);
        const cleanup = () => {
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", clearHighlight);
            clearHighlight();
            if (cancel === close) {
                cancel = undefined;
                locate = undefined;
            }
        };
        cancel = close;
        port.onDisconnect.addListener(cleanup);
        port.onMessage.addListener((msg: any) => {
            if (cancel !== close) return;
            // A preview never consumes or extends the one-shot fill request.
            if (msg && typeof msg === "object" && "preview" in msg) {
                if (!inline && !panel && !role && !shortcut && current() && Date.now() < until)
                    highlight.show(targets, msg.preview);
                else clearHighlight();
                return;
            }
            // The toolbar popup can dismiss the inline picker. Consume its trusted
            // gesture first and retain authorization only for this exact assertion.
            if (
                msg?.verifyPasskey &&
                !verifying &&
                pending?.request.userVerification === "required" &&
                current() &&
                Date.now() < until &&
                prepared &&
                prepared.unchanged() &&
                eligible() &&
                (!panel || panel.valid()) &&
                (!inline || (inline.approved() && inline.acceptsPasskey()))
            ) {
                verifying = true;
                clearTimeout(timer);
                until = Date.now() + ceremonyTimeout;
                timer = setTimeout(close, ceremonyTimeout);
                port.postMessage("verificationReady");
                return;
            }
            cleanup();
            const valid =
                current() &&
                (!embedded || (!msg.assertion && !msg.manualText)) &&
                (!verifying || (!!msg.assertion && !msg.values && !msg.manualText)) &&
                (!msg.assertion || verifying || pending?.request.userVerification !== "required") &&
                (verifying ||
                    !inline ||
                    (!msg.manualText &&
                        inline.approved() &&
                        (msg.assertion ? inline.acceptsPasskey() : inline.accepts(msg.values, msg.only)))) &&
                (!demo ||
                    (action === "login" && (!!msg.assertion || (!!msg.values && !msg.values.totp))) ||
                    (action === "totp" &&
                        !msg.assertion &&
                        !msg.only &&
                        /^\d{6}$/.test(msg.values?.totp) &&
                        Object.keys(msg.values).length === 1)) &&
                (verifying || !panel || panel.valid()) &&
                (!shortcut || (!msg.assertion && !msg.manualText)) &&
                (!msg.manualText || (!role && allowsText(targets))) &&
                Date.now() < Math.min(until, msg.expires);
            const result = !valid
                ? "changed"
                : msg.assertion
                ? pending &&
                  prepared &&
                  prepared.unchanged() &&
                  eligible() &&
                  conditional?.complete(pending, msg.assertion)
                    ? "filled"
                    : "changed"
                : write(msg.values, msg.only);
            port.postMessage(result);
            if (result === "filled" && !msg.assertion) inline?.advance();
        });
        return Promise.resolve(true);
    });
}

const demo = !!passkeyDemoOrigin(location.href);
if (!embedded && (location.protocol === "https:" || demo) && self.isSecureContext) install(demo);
else if (
    embedded &&
    process.env.PL_EXTENSION_BROWSER === "chromium" &&
    window.parent === window.top &&
    self.isSecureContext &&
    self.origin === location.origin &&
    location.protocol === "https:" &&
    location.ancestorOrigins?.length === 1
) {
    // Don't scan unrelated frames or install listeners there.
    void browser.runtime
        .sendMessage({ type: "loginFrame" })
        .then((ok) => {
            if (ok === true) install(false);
        })
        .catch(() => {});
}
