import { Button } from "@padloc/app/src/elements/button";
import { Select } from "@padloc/app/src/elements/select";
import { PlIcon } from "@padloc/app/src/elements/icon";
import browser from "webextension-polyfill";
import { fillKey, FillKey, keyHint } from "./keys";
import { framePort, InlineData, SidebarDestination } from "./protocol";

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
    document.body.classList.toggle("theme-dark", matchMedia("(prefers-color-scheme: dark)").matches);
    const main = document.querySelector("main")!;
    const header = document.querySelector("header")!;
    const actions = document.querySelector("section")!;
    const close = document.querySelector<Button>("#close")!;
    const open = document.querySelector<Button>("#open")!;
    let ended = false;
    let busy = false;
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
        main.replaceChildren();
        channel.postMessage("close");
        port.disconnect();
    };
    const active = (fromPage = false) =>
        !ended &&
        !main.hidden &&
        Date.now() < expires &&
        (fromPage || document.hasFocus()) &&
        document.visibilityState === "visible";
    type Launch = SidebarDestination | "unlock";
    const choose = (el: Button, id: string, key?: FillKey, fromPage = false, click?: MouseEvent, launch?: Launch) => {
        if (busy || !active(fromPage) || performance.now() < enabledAt) return;
        const rect = el.getBoundingClientRect();
        const x = click?.detail ? click.clientX : rect.left + rect.width / 2;
        const y = click?.detail ? click.clientY : rect.top + rect.height / 2;
        if (document.elementFromPoint(x, y) !== el) return finish();
        busy = true;
        pending = { id, fromPage };
        channel.postMessage({ type: "select", x, y, key, open: launch });
    };
    const shortcut = (key: FillKey, fromPage: boolean) => {
        const binding = bindings.get(key);
        if (!binding || performance.now() < enabledAt) {
            if (fromPage) channel.postMessage("unavailable");
            return;
        }
        choose(binding.el, binding.id, key, fromPage);
    };
    const bind = (el: Button, id: string, launch?: Launch) => {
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
    const action = (label: string, iconName: string, style: "primary" | "" = "") => {
        const el = new Button();
        el.className = style;
        el.label = label;
        const content = document.createElement("span");
        content.className = "action";
        const icon = new PlIcon();
        icon.icon = iconName;
        const text = document.createElement("bdi");
        text.textContent = text.title = label;
        content.append(icon, text);
        el.append(content);
        return { el, content };
    };
    const button = (label: string, id: string, name: string, key: FillKey, iconName: string) => {
        const { el, content } = action(label, iconName);
        el.label = [label, name].join(" · ");
        if (key === "login" ? event.data.loginKey : event.data.fieldKey) {
            const hint = document.createElement("kbd");
            hint.textContent = keyHint(key);
            content.append(hint);
            el.setAttribute("aria-keyshortcuts", key === "login" ? "Alt+Shift+Enter" : "Alt+Enter");
            bindings.set(key, { el, id });
        }
        bind(el, id);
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
        // The parent verifies a trusted key on the original input. Never
        // take a row or action ID from it, even over the private channel.
        if (data?.type === "shortcut" && !busy && active(true)) return shortcut(data.key, true);
        if (data !== "approved" || !pending?.id || !active(pending.fromPage)) return finish();
        port.postMessage(pending.id);
        pending = undefined;
    };
    close.addEventListener("click", finish);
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
    port.onDisconnect.addListener(finish);
    port.onMessage.addListener((message) => {
        const data = message as InlineData;
        if (ended || expires || data.origin !== event.origin || Date.now() >= data.expires) return finish();
        expires = data.expires;
        setTimeout(finish, expires - Date.now());
        close.label = data.closeLabel;
        if ("locked" in data) {
            main.className = "locked";
            actions.remove();
            open.remove();
            const unlock = action(data.openLabel, "unlock", "primary").el;
            unlock.id = "unlock";
            main.append(unlock);
            bind(unlock, "", "unlock");
            channel.postMessage("ready");
            return;
        }
        if (event.data.sidebarOpen) open.remove();
        else {
            open.label = open.title = data.openLabel;
            bind(open, "", "showSuggestions");
        }
        if ("emptyLabel" in data) {
            const title = document.createElement("bdi");
            title.textContent = title.title = data.emptyLabel;
            header.prepend(title);
            const create = action(data.createLabel, "add", "primary").el;
            const browse = action(data.browseLabel, "vaults").el;
            bind(create, "", "createItem");
            bind(browse, "", "browseItems");
            actions.append(create, browse);
            channel.postMessage("ready");
            return;
        }
        if (!data.rows.length) return finish();
        const showItem = (index: number) => {
            if (ended) return;
            if (busy) return finish();
            pressed = undefined;
            const row = data.rows[index];
            if (!row) return finish();
            bindings.clear();
            const field = button(row.fieldLabel, row.field, row.name, "field", row.fieldIcon);
            const login = row.login && button(data.loginLabel, row.login, row.name, "login", "login");
            (login || field).classList.add("primary");
            actions.replaceChildren(field);
            if (login) {
                actions.prepend(login);
                if (!event.data.sidebarOpen && !open.isConnected) header.insertBefore(open, close);
            } else if (!event.data.sidebarOpen) {
                open.remove();
                const launch = action(data.openPadlocLabel, "sidebar").el;
                launch.id = "open-padloc";
                bind(launch, "", "showSuggestions");
                actions.append(launch);
            }
        };
        if (data.rows.length === 1) {
            const name = document.createElement("bdi");
            name.textContent = name.title = data.rows[0].name;
            header.prepend(name);
        } else {
            const select = new Select<number>();
            select.className = "transparent slim";
            select.nativePicker = true;
            select.accessibleLabel = data.itemsLabel;
            select.options = data.rows.map((row, value) => ({ label: row.name, value }));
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
