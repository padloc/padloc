import browser from "webextension-polyfill";
import { framePort, InlineData } from "./protocol";

// This web-accessible shell stays blank until both the private channel and
// the worker authenticate the original top document. Never message the page.
function start(event: MessageEvent) {
    if (
        !event.isTrusted ||
        window === parent ||
        parent !== top ||
        event.source !== parent ||
        event.data?.type !== "padloc-inline" ||
        typeof event.data.token !== "string" ||
        event.ports.length !== 1
    )
        return;
    window.removeEventListener("message", start);
    const channel = event.ports[0];
    const port = browser.runtime.connect({ name: framePort });
    const main = document.querySelector("main")!;
    const header = document.querySelector("header")!;
    const actions = document.querySelector("section")!;
    const close = document.querySelector<HTMLButtonElement>("#close")!;
    let ended = false;
    let busy = false;
    let pending: string | undefined;
    let pressed: HTMLButtonElement | undefined;
    let enabledAt = Infinity;
    let expires = 0;
    const finish = () => {
        if (ended) return;
        ended = true;
        main.hidden = true;
        main.replaceChildren();
        channel.postMessage("close");
        port.disconnect();
    };
    const active = () =>
        !ended && Date.now() < expires && document.hasFocus() && document.visibilityState === "visible";
    const button = (label: string, id: string, name: string) => {
        const el = document.createElement("button");
        el.type = "button";
        el.textContent = label;
        el.setAttribute("aria-label", [label, name].join(" · "));
        el.addEventListener("pointerdown", (e) => {
            pressed = e.isTrusted && e.button === 0 && e.isPrimary && performance.now() >= enabledAt ? el : undefined;
        });
        el.addEventListener("keydown", (e) => {
            pressed =
                e.isTrusted && !e.repeat && (e.key === "Enter" || e.key === " ") && performance.now() >= enabledAt
                    ? el
                    : undefined;
        });
        el.addEventListener("click", (e) => {
            const valid = e.isTrusted && pressed === el && !busy && active() && navigator.userActivation.isActive;
            pressed = undefined;
            if (!valid) return;
            const rect = el.getBoundingClientRect();
            const x = e.detail ? e.clientX : rect.left + rect.width / 2;
            const y = e.detail ? e.clientY : rect.top + rect.height / 2;
            if (document.elementFromPoint(x, y) !== el) return finish();
            busy = true;
            pending = id;
            channel.postMessage({ type: "select", x, y });
        });
        return el;
    };
    channel.onmessage = ({ data }) => {
        if (data === "reveal" && expires && !ended && main.hidden) {
            main.hidden = false;
            if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
                main.animate([{ opacity: 0 }, { opacity: 1 }], {
                    delay: 145,
                    duration: 100,
                    fill: "backwards",
                    easing: "ease-out",
                });
            }
            enabledAt = performance.now() + 275;
            return;
        }
        if (data !== "approved" || !pending || !active()) return finish();
        port.postMessage(pending);
        pending = undefined;
    };
    close.addEventListener("click", finish);
    window.addEventListener("pagehide", finish);
    window.addEventListener("blur", finish);
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") finish();
    });
    port.onDisconnect.addListener(finish);
    port.onMessage.addListener((message) => {
        const data = message as InlineData;
        if (ended || expires || data.origin !== event.origin || !data.rows.length || Date.now() >= data.expires)
            return finish();
        expires = data.expires;
        setTimeout(finish, expires - Date.now());
        close.setAttribute("aria-label", data.closeLabel);
        const showItem = (index: number) => {
            if (ended || busy) return;
            pressed = undefined;
            const row = data.rows[index];
            if (!row) return finish();
            actions.replaceChildren(button(data.fieldLabel, row.field, row.name));
            if (row.login) actions.append(button(data.loginLabel, row.login, row.name));
        };
        if (data.rows.length === 1) {
            const name = document.createElement("bdi");
            name.textContent = name.title = data.rows[0].name;
            header.prepend(name);
        } else {
            const select = document.createElement("select");
            select.setAttribute("aria-label", data.itemsLabel);
            for (const row of data.rows) select.add(new Option(row.name));
            // Use the index, since different vault items can have the same name.
            select.addEventListener("change", () => showItem(select.selectedIndex));
            header.prepend(select);
        }
        showItem(0);
        // Wait for the top frame to start expanding the actual field button.
        channel.postMessage("ready");
    });
    port.postMessage({ token: event.data.token });
}
window.addEventListener("message", start);
