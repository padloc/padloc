import browser from "webextension-polyfill";
import { detectLogin } from "./dom";

// A page may move, cover or imitate this button. It can only request that
// the browser open Padloc. All choices stay in the extension's own popup.
export function installInlineLauncher() {
    let dismiss: (() => void) | undefined;
    let generation = 0;
    const hide = () => {
        generation++;
        dismiss?.();
        dismiss = undefined;
    };
    window.addEventListener("pagehide", hide, true);
    window.addEventListener("blur", hide);
    document.addEventListener("focusout", hide, true);
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape") hide();
        },
        true
    );
    document.addEventListener(
        "focusin",
        async (event) => {
            hide();
            const field = event.composedPath()[0];
            if (
                !(field instanceof HTMLInputElement) ||
                !["text", "email", "tel", "password", "number"].includes(field.type)
            )
                return;
            const id = generation;
            try {
                const label = await browser.runtime.sendMessage({ type: "inlineLabel" });
                if (
                    typeof label !== "string" ||
                    !label ||
                    generation !== id ||
                    !field.matches(":focus") ||
                    !Object.values(detectLogin() || {}).includes(field)
                )
                    return;
                dismiss = show(field, label, hide);
            } catch {
                /* The extension may have been reloaded. */
            }
        },
        true
    );
}

function show(field: HTMLInputElement, label: string, hide: () => void) {
    const host = document.createElement("span");
    host.style.cssText =
        "all:initial!important;position:fixed!important;z-index:2147483647!important;width:26px!important;height:26px!important;";
    const root = host.attachShadow({ mode: "closed" });
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    // Keep normal tab order. The extension's browser shortcut opens the same picker.
    button.tabIndex = -1;
    button.style.cssText =
        "display:grid;place-items:center;cursor:pointer;background:#1262bd;color:white;width:26px;height:26px;border-radius:8px;border:1px solid #fff9;padding:0;box-shadow:0 1px 5px #0003";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", "18");
    icon.setAttribute("height", "18");
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("fill-rule", "evenodd");
    path.setAttribute(
        "d",
        "M5 10H6V7A6 6 0 0 1 18 7V10H19Q21 10 21 12V20Q21 22 19 22H5Q3 22 3 20V12Q3 10 5 10M9 10H15V7A3 3 0 0 0 9 7ZM11 16V19H13V16A2 2 0 1 0 11 16"
    );
    icon.append(path);
    button.append(icon);
    root.append(button);
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", async (e) => {
        if (!e.isTrusted || !field.matches(":focus") || !document.hasFocus() || !host.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        hide();
        await browser.runtime.sendMessage({ type: "openInlinePicker" }).catch(() => {});
    });
    const position = () => {
        const rect = field.getBoundingClientRect();
        if (!field.isConnected || rect.width < 85 || rect.height < 16 || rect.top < 0 || rect.bottom > innerHeight)
            return hide();
        const rtl = getComputedStyle(field).direction === "rtl";
        const outside = rtl ? rect.left - 30 : rect.right + 4;
        const top = Math.max(0, rect.top + (rect.height - 26) / 2);
        const neighbor = document.elementFromPoint(outside + 13, top + 13);
        const room =
            outside >= 0 &&
            outside + 26 <= innerWidth &&
            !neighbor?.closest("button,a,input,select,textarea,[role=button]");
        if (!room && rect.height < 26) return hide();
        const left = room ? outside : rtl ? rect.left + 6 : rect.right - 32;
        if (left < 0 || left + 26 > innerWidth) return hide();
        host.style.setProperty("left", left + "px", "important");
        host.style.setProperty("top", top + "px", "important");
    };
    document.documentElement.append(host);
    const observer = new ResizeObserver(position);
    observer.observe(field);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    field.addEventListener("input", hide);
    const frame = requestAnimationFrame(position);
    return () => {
        cancelAnimationFrame(frame);
        host.remove();
        observer.disconnect();
        window.removeEventListener("resize", position);
        window.removeEventListener("scroll", position, true);
        field.removeEventListener("input", hide);
    };
}
