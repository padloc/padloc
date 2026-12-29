import logoDraw from "!!raw-loader!assets/logo-draw.svg";
import { html } from "lit";
import { Button } from "@padloc/app/src/elements/button";
import { Select } from "@padloc/app/src/elements/select";
import { PlIcon } from "@padloc/app/src/elements/icon";
import "@padloc/app/src/elements/watercolor";
import browser from "webextension-polyfill";
import { fillKey, FillKey, keyHint } from "./keys";
import { framePort, InlineData, SidebarDestination } from "./protocol";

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
    const header = document.querySelector("header")!;
    const actions = document.querySelector("section")!;
    const close = document.querySelector<Button>("#close")!;
    const open = document.querySelector<Button>("#open")!;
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
        return { el, content, icon };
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
            const title = document.createElement("bdi");
            title.textContent = data.warning.title;
            const warning = new PlIcon();
            warning.icon = "warning";
            header.replaceChildren(warning, title, close);
            actions.setAttribute("role", "alert");
            actions.textContent = data.warning.message;
            setTimeout(finish, 6000);
            return;
        }
        if (ended || expires || data.origin !== event.origin || Date.now() >= data.expires) return finish();
        expires = data.expires;
        enabledAt = performance.now() + 275;
        setTimeout(finish, expires - Date.now());
        close.label = data.closeLabel;
        if ("locked" in data) {
            main.className = "locked";
            actions.remove();
            open.remove();
            const blooms = document.createElement("pl-watercolor");
            blooms.setAttribute("start", "");
            blooms.setAttribute("compact", "");
            blooms.setAttribute("animate", "");
            blooms.setAttribute("aria-hidden", "true");
            main.prepend(blooms);
            const unlock = action(data.openLabel, "unlock", "primary").el;
            unlock.id = "unlock";
            // Reuse the start screen drawing without loading app state in this frame.
            const logo = document.createElement("span");
            logo.id = "logo";
            const svg = new DOMParser().parseFromString(logoDraw, "image/svg+xml").documentElement;
            svg.setAttribute("width", "144");
            svg.setAttribute("height", "48");
            logo.attachShadow({ mode: "open" }).append(svg);
            main.append(logo, unlock);
            bind(unlock, "", "unlock");
            channel.postMessage("ready");
            return;
        }
        open.label = open.title = data.openLabel;
        if ("emptyLabel" in data) {
            if (data.popup) open.querySelector<PlIcon>("pl-icon")!.icon = "popup";
            if (event.data.sidebarOpen && !data.popup) open.remove();
            else bind(open, "", "showSuggestions");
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
        open.querySelector<PlIcon>("pl-icon")!.icon = "show";
        // Bind once and update the navigation token on each selection.
        const detail = { itemToken: data.rows[0].itemToken };
        bind(open, "", detail);
        const badge = document.createElement("span");
        badge.id = "item-icon";
        badge.ariaHidden = "true";
        const showItem = (index: number) => {
            if (ended) return;
            if (busy) return finish();
            pressed = undefined;
            const row = data.rows[index];
            if (!row) return finish();
            bindings.clear();
            const fallback = new PlIcon();
            fallback.icon = row.icon;
            badge.replaceChildren(fallback);
            if (row.favicon) {
                const image = new Image();
                image.referrerPolicy = "no-referrer";
                image.alt = "";
                image.onload = () => fallback.replaceWith(image);
                image.src = row.favicon;
            }
            passkeyId = undefined;
            if ("passkey" in row) {
                passkeyId = row.passkey;
                const { el, content } = action(row.passkeyLabel, "passkey", "primary");
                const account = document.createElement("bdi");
                account.className = "account";
                account.textContent = account.title = row.account;
                content.append(account);
                el.label = [row.passkeyLabel, row.account].join(" · ");
                bind(el, row.passkey);
                actions.replaceChildren(el);
            } else {
                const field = button(row.fieldLabel, row.field, row.name, "field", row.fieldIcon);
                const login = row.login && button(data.loginLabel, row.login, row.name, "login", "login");
                (login || field).classList.add("primary");
                actions.replaceChildren(field);
                if (login) actions.prepend(login);
            }
            detail.itemToken = row.itemToken;
            if ("login" in row && row.login) {
                if (!open.isConnected) header.insertBefore(open, close);
            } else {
                open.remove();
                const { el, content, icon } = action(data.openPadlocLabel, "arrow-right");
                content.append(icon);
                el.id = "open-padloc";
                bind(el, "", detail);
                actions.append(el);
            }
        };
        if (data.rows.length === 1) {
            const name = document.createElement("bdi");
            name.textContent = name.title = data.rows[0].name;
            header.prepend(badge, name);
        } else {
            const select = new Select<number>();
            select.className = "transparent slim";
            select.nativePicker = true;
            select.accessibleLabel = data.itemsLabel;
            // The native menu stays outside the frame. The selected display
            // includes the current item's icon under the same click target.
            select.append(badge);
            const multiplePasskeys = data.rows.filter((row) => "passkey" in row).length > 1;
            select.options = data.rows.map((row, value) => {
                let label = row.methodLabel ? [row.name, row.methodLabel].join(" · ") : row.name;
                if ("passkey" in row && multiplePasskeys) label += ` (${row.account})`;
                return {
                    label,
                    value,
                    content: html`<span class="horizontal center-aligning layout"
                        ><slot></slot><bdi class="ellipsis">${label}</bdi></span
                    >`,
                };
            });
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
