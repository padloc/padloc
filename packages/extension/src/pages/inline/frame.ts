import { nothing, render } from "lit";
import type { Button } from "@padloc/app/src/elements/button";
import { pickerView, warningView, type Launch } from "./frame-view";
import browser from "webextension-polyfill";
import { fillKey, FillKey } from "../../lib/autofill/keys";
import { framePort, InlineData } from "../../lib/autofill/protocol";

// This web-accessible shell stays blank until both the private channel and
// the worker authenticate the original top document. Never message the page.
function start(event: MessageEvent) {
    if (
        !event.isTrusted ||
        window === parent ||
        (parent !== top && parent.parent !== top) ||
        event.source !== parent ||
        event.data?.type !== "padloc-inline" ||
        typeof event.data.token !== "string" ||
        event.ports.length !== 1
    )
        return;
    window.removeEventListener("message", start);
    const channel = event.ports[0];
    const port = browser.runtime.connect({ name: framePort });
    document.body.classList.toggle("theme-dark", matchMedia("(prefers-color-scheme: dark)").matches);
    const main = document.querySelector("main")!;
    let closeLabel = "";
    let ended = false;
    let busy = false;
    let showingWarning = false;
    let pending: { id: string; fromPage: boolean } | undefined;
    const bindings = new Map<FillKey, { el: Button; id: string }>();
    let pressed: Button | undefined;
    let enabledAt = Infinity;
    let expires = 0;
    const finish = () => {
        if (ended) return;
        ended = true;
        main.hidden = true;
        bindings.clear();
        render(nothing, main);
        channel.postMessage("close");
        port.disconnect();
    };
    const active = (fromPage = false) =>
        !ended &&
        !main.hidden &&
        Date.now() < expires &&
        (fromPage || document.hasFocus()) &&
        document.visibilityState === "visible";

    let passkeyId: string | undefined;
    const choose = (el: Button, id: string, key?: FillKey, fromPage = false, click?: MouseEvent, launch?: Launch) => {
        if (busy || !active(fromPage) || performance.now() < enabledAt) return;
        const rect = el.getBoundingClientRect();
        const x = click?.detail ? click.clientX : rect.left + rect.width / 2;
        const y = click?.detail ? click.clientY : rect.top + rect.height / 2;
        if (document.elementFromPoint(x, y) !== el) return finish();
        busy = true;
        pending = { id, fromPage };
        channel.postMessage({ type: "select", x, y, key, open: launch, passkey: id === passkeyId || undefined });
    };
    const shortcut = (key: FillKey, fromPage: boolean) => {
        const binding = bindings.get(key);
        if (!binding || performance.now() < enabledAt) {
            if (fromPage) channel.postMessage("unavailable");
            return;
        }
        choose(binding.el, binding.id, key, fromPage);
    };
    const bind = (el: Button, id: string, launch?: Launch, key?: FillKey) => {
        if (key) bindings.set(key, { el, id });
        el.addEventListener("pointerdown", (e) => {
            pressed = e.isTrusted && e.button === 0 && e.isPrimary && performance.now() >= enabledAt ? el : undefined;
        });
        el.addEventListener("keydown", (e) => {
            pressed =
                e.isTrusted &&
                !e.repeat &&
                !e.isComposing &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey &&
                (e.key === "Enter" || e.key === " ") &&
                performance.now() >= enabledAt
                    ? el
                    : undefined;
        });
        el.addEventListener("click", (e) => {
            const valid = e.isTrusted && pressed === el && navigator.userActivation.isActive;
            pressed = undefined;
            if (valid) choose(el, id, undefined, false, e, launch);
        });
    };
    channel.onmessage = ({ data }) => {
        if (data === "reveal" && expires && !ended && main.hidden) {
            main.hidden = false;
            const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
            if (!reduced) {
                main.animate([{ opacity: 0 }, { opacity: 1 }], {
                    duration: 100,
                    easing: "ease-out",
                });
            }
            // Keep at least 130 ms of visible UI before accepting input.
            enabledAt = Math.max(enabledAt, performance.now() + 130);
            return;
        }
        // The parent verifies a trusted key on the original input. Never
        // take a row or action ID from it, even over the private channel.
        if (data?.type === "shortcut" && !busy && active(true)) return shortcut(data.key, true);
        if (data !== "approved" || !pending?.id || !active(pending.fromPage)) return finish();
        port.postMessage(pending.id);
        pending = undefined;
    };

    window.addEventListener("pagehide", finish);
    window.addEventListener("blur", finish);
    document.addEventListener(
        "keydown",
        (e) => {
            const control = e.composedPath()[0];
            if (control instanceof HTMLSelectElement && CSS.supports("selector(:open)") && control.matches(":open"))
                return;
            if (e.key === "Escape") return finish();
            const key = fillKey(e);
            if (!key) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            if (!e.repeat && navigator.userActivation.isActive) shortcut(key, false);
        },
        true
    );
    port.onDisconnect.addListener(() => {
        if (!showingWarning) finish();
    });
    port.onMessage.addListener((message) => {
        const data = message as InlineData | { warning: { title: string; message: string } };
        if ("warning" in data) {
            if (!busy || pending || !active(true)) return finish();
            // This is a terminal result from the worker. Discard all actions
            // and account labels, retaining only the dismiss control.
            showingWarning = true;
            bindings.clear();
            render(warningView(data.warning, closeLabel, finish), main);
            setTimeout(finish, 6000);
            return;
        }
        if (ended || expires || data.origin !== event.origin || Date.now() >= data.expires) return finish();
        expires = data.expires;
        enabledAt = performance.now() + 275;
        setTimeout(finish, expires - Date.now());
        closeLabel = data.closeLabel;
        main.classList.toggle("locked", "locked" in data);
        const showItem = (index: number) => {
            if (ended) return;
            if (busy) return finish();
            pressed = undefined;
            bindings.clear();
            const row = "rows" in data ? data.rows[index] : undefined;
            if ("rows" in data && !row) return finish();
            passkeyId = row && "passkey" in row ? row.passkey : undefined;
            render(pickerView(data, index, event.data, { bind, finish, showItem }), main);
        };
        showItem(0);
        if (ended) return;
        // Wait for the top frame to start expanding the actual field button.
        channel.postMessage("ready");
    });
    port.postMessage({ token: event.data.token });
}
window.addEventListener("message", start);
