import browser from "webextension-polyfill";
import { loadLanguage, translate as $l } from "@padloc/locale/src/translate";
import { Choice, framePort, Suggestions } from "./protocol";

// This shell is web-accessible. It has no access to the app instance or
// vault, and a stand-alone embed has no grant. No data goes to window.parent.
function start(event: MessageEvent) {
    if (
        !event.isTrusted ||
        window === parent ||
        parent !== top ||
        event.source !== parent ||
        event.data?.type !== "padloc-inline" ||
        typeof event.data?.token !== "string" ||
        event.ports.length !== 1
    )
        return;
    window.removeEventListener("message", start);
    const channel = event.ports[0];
    const port = browser.runtime.connect({ name: framePort });
    const main = document.querySelector("main")!;
    const list = document.getElementById("list")!;
    const search = document.querySelector("input")!;
    const popup = document.getElementById("popup")!;
    const passkey = document.getElementById("passkey")!;
    const close = document.getElementById("close")!;
    let ready = false,
        busy = false,
        ended = false;
    let pending: string | undefined;
    let enabledAt = Infinity,
        expires = 0;
    let pressed: HTMLButtonElement | undefined;
    const finish = (action: "close" | "popup") => {
        if (ended) return;
        ended = true;
        main.hidden = true;
        list.replaceChildren();
        channel.postMessage(action);
        port.disconnect();
    };
    const active = () =>
        !ended && ready && Date.now() < expires && document.hasFocus() && document.visibilityState === "visible";
    const note = (text: string) => {
        const message = document.createElement("p");
        message.role = "status";
        message.textContent = text;
        list.replaceChildren(message);
    };
    const choose = (button: HTMLButtonElement, id: string) => {
        button.addEventListener("pointerdown", (e) => {
            pressed =
                e.isTrusted && e.button === 0 && e.isPrimary && performance.now() >= enabledAt ? button : undefined;
        });
        button.addEventListener("keydown", (e) => {
            pressed =
                e.isTrusted && !e.repeat && (e.key === "Enter" || e.key === " ") && performance.now() >= enabledAt
                    ? button
                    : undefined;
        });
        button.addEventListener("click", (e) => {
            const valid = e.isTrusted && !busy && pressed === button && active() && navigator.userActivation.isActive;
            pressed = undefined;
            if (!valid) return;
            const rect = button.getBoundingClientRect();
            const x = e.detail ? e.clientX : rect.left + rect.width / 2;
            const y = e.detail ? e.clientY : rect.top + rect.height / 2;
            if (!button.contains(document.elementFromPoint(x, y))) return finish("popup");
            busy = true;
            pending = id;
            channel.postMessage({ type: "select", x, y });
        });
    };
    channel.onmessage = ({ data }) => {
        if (data !== "approved" || !pending || !busy || !active()) return finish("close");
        port.postMessage(pending);
        pending = undefined;
        list.setAttribute("aria-busy", "true");
    };
    const render = (data: Suggestions) => {
        const query = search.value.toLocaleLowerCase();
        list.replaceChildren();
        pressed = undefined;
        enabledAt = performance.now() + 250;
        for (const choice of data.choices) {
            if (!(choice.name + " " + choice.description).toLocaleLowerCase().includes(query)) continue;
            const group = document.createElement("article");
            const row = document.createElement("button");
            row.className = "row";
            const identity = document.createElement("span");
            const title = document.createElement("bdi");
            title.textContent = choice.name;
            const desc = document.createElement("small");
            desc.dir = "auto";
            desc.textContent = choice.description;
            identity.append(title, desc);
            const action = document.createElement("b");
            action.textContent = actionText(choice, data);
            row.append(identity, action);
            choose(row, choice.id);
            group.append(row);
            if (choice.fields?.length) {
                const fields = document.createElement("div");
                fields.className = "fields";
                for (const field of choice.fields) {
                    const button = document.createElement("button");
                    button.textContent = field.label;
                    button.dir = "auto";
                    button.title = field.action === "password" ? $l("Fill password") : $l("Fill username");
                    button.setAttribute("aria-label", [button.title, field.label, choice.name].join(" · "));
                    choose(button, field.id);
                    fields.append(button);
                }
                group.append(fields);
            }
            list.append(group);
        }
        if (!list.childElementCount) note($l("No matching accounts"));
    };
    close.addEventListener("click", () => finish("close"));
    popup.addEventListener("click", () => finish("popup"));
    passkey.addEventListener("click", () => finish("popup"));
    window.addEventListener("pagehide", () => finish("close"));
    window.addEventListener("blur", () => finish("close"));
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") return finish("close");
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        const buttons = Array.from(list.querySelectorAll("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (!buttons.length) return;
        e.preventDefault();
        const next = e.key === "ArrowDown" ? index + 1 : index < 0 ? buttons.length - 1 : index - 1;
        buttons[(next + buttons.length) % buttons.length].focus();
    });
    port.onDisconnect.addListener(() => finish(ready ? "close" : "popup"));
    port.onMessage.addListener(async (message: any) => {
        if (ended) return;
        if ("result" in message) {
            if (message.result === "filled") return finish("close");
            note(
                message.result === "partial"
                    ? $l("Only part of the form was filled. Check the page before continuing.")
                    : $l("The page changed or the request expired. Reopen Padloc to try again.")
            );
            search.hidden = true;
            return;
        }
        const data = message as Suggestions;
        if (ready || !data.expires || data.origin !== event.origin) return finish("popup");
        expires = data.expires;
        if (data.locale) await loadLanguage(data.locale).catch(() => {});
        if (ended || Date.now() >= expires) return finish("close");
        document.documentElement.lang = data.locale || "en";
        document.getElementById("origin")!.textContent = new URL(data.origin).host;
        close.setAttribute("aria-label", $l("Close"));
        popup.textContent = $l("Open Padloc") + " ↗";
        passkey.hidden = !data.hasPasskey;
        passkey.textContent = $l("Use passkey") + " ↗";
        search.hidden = data.choices.length <= 5;
        search.placeholder = $l("Search accounts");
        search.setAttribute("aria-label", search.placeholder);
        search.addEventListener("input", () => render(data));
        render(data);
        main.hidden = false;
        ready = true;
        channel.postMessage("ready");
        setTimeout(() => finish("close"), expires - Date.now());
    });
    port.postMessage({ token: event.data.token });
}

function actionText(choice: Choice, data: Suggestions) {
    if (data.action === "email") return $l("Fill email");
    switch (choice.action) {
        case "login":
            return $l("Fill login");
        case "username":
            return $l("Fill username");
        case "password":
            return $l("Fill password");
        case "totp":
            return $l("Fill code");
        default:
            throw new Error("Unsupported inline action");
    }
}
window.addEventListener("message", start);
