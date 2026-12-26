import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { detectLogin } from "./dom";

import { mountSurface, openPopup, Surface } from "./surface";

// The launcher knows nothing about vault matches and cannot authorize a fill.
export function installInlineLauncher() {
    let dismiss: (() => void) | undefined;
    let generation = 0;
    let surface: Surface | undefined;
    const open = async (field: HTMLInputElement, label: string) => {
        const targets = detectLogin();
        if (!targets || !Object.values(targets).includes(field)) return;
        hide();
        surface?.close();
        surface = undefined;
        const id = generation;
        if (process.env.PL_EXTENSION_BROWSER === "chromium") {
            try {
                const token = await browser.runtime.sendMessage({ type: "beginInline" });
                if (generation !== id || !field.matches(":focus") || !document.hasFocus()) return;
                if (typeof token === "string" && token) surface = mountSurface(field, targets, token, label);
            } catch {
                /* Unsupported visibility tracking or a blocked frame. */
            }
        }
        if (!surface) await openPopup();
    };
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
                dismiss = show(field, label, hide, open);
            } catch {
                /* The extension may have been reloaded. */
            }
        },
        true
    );
    return {
        claim: (token: string) => surface?.claim(token),
        dismiss: () => {
            surface?.close();
            surface = undefined;
        },
    };
}

function show(
    field: HTMLInputElement,
    label: string,
    hide: () => void,
    open: (el: HTMLInputElement, label: string) => Promise<void>
) {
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
        "display:grid;place-items:center;cursor:pointer;background:white;width:26px;height:26px;border-radius:8px;border:1px solid #292d3429;padding:0;box-shadow:0 1px 5px #0002";
    // Bundle the same mark as the app without a web-accessible extension URL.
    const icon = new DOMParser().parseFromString(appIcon, "image/svg+xml").documentElement;
    icon.setAttribute("width", "20");
    icon.setAttribute("height", "20");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    root.append(button);
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", async (e) => {
        if (!e.isTrusted || !field.matches(":focus") || !document.hasFocus() || !host.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = button.getBoundingClientRect();
        if (document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) !== host) return;
        await open(field, label);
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
