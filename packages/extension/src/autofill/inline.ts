import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { detectLogin, passwordUrlRisk } from "./dom";
import type { LauncherLabels } from "./protocol";

// The launcher knows nothing about vault matches and cannot authorize a fill.
export function installInlineLauncher() {
    let dismiss: (() => void) | undefined;
    let generation = 0;
    const open = (field: HTMLInputElement) => {
        if (!Object.values(detectLogin(field) || {}).includes(field)) return;
        hide();
        // Preserve the click's user activation through the message to Chrome.
        void browser.runtime.sendMessage({ type: "openFromField" }).catch(() => {});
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
                const labels: LauncherLabels | false = await browser.runtime.sendMessage({ type: "inlineLabel" });
                if (!labels || !labels.open || generation !== id || !field.matches(":focus")) return;
                const targets = detectLogin(field);
                if (!targets || !Object.values(targets).includes(field)) return;
                dismiss = show(field, labels, hide, open);
            } catch {
                /* The extension may have been reloaded. */
            }
        },
        true
    );
}

function show(field: HTMLInputElement, labels: LauncherLabels, hide: () => void, open: (el: HTMLInputElement) => void) {
    const host = document.createElement("span");
    host.style.cssText =
        "all:initial!important;position:fixed!important;z-index:2147483647!important;width:26px!important;height:26px!important;";
    const root = host.attachShadow({ mode: "closed" });
    const button = document.createElement("button");
    button.type = "button";
    button.title = labels.open;
    button.setAttribute("aria-label", labels.open);
    // Keep normal tab order. The toolbar shortcut is available to keyboard users.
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
    const warning = document.createElement("span");
    // Use the browser's hover tooltip so no warning text overlays the form by default.
    warning.textContent = "⚠︎";
    warning.title = labels.password;
    warning.setAttribute("role", "img");
    warning.setAttribute("aria-label", labels.password);
    warning.style.cssText =
        "position:absolute;top:4px;display:grid;place-items:center;box-sizing:border-box;width:18px;height:18px;cursor:help;border-radius:50%;border:1px solid #d59b37;background:#fff2cf;color:#603900;font:600 13px/1 system-ui;user-select:none";
    warning.addEventListener("mousedown", (e) => e.preventDefault());
    const updateWarning = () => {
        if (passwordUrlRisk(field)) {
            if (!warning.parentNode) root.append(warning);
        } else warning.remove();
    };
    updateWarning();
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => {
        if (!e.isTrusted || !field.matches(":focus") || !document.hasFocus() || !host.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = button.getBoundingClientRect();
        if (document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) !== host) return;
        open(field);
    });
    const position = () => {
        const rect = field.getBoundingClientRect();
        if (!field.isConnected || rect.width < 85 || rect.height < 16 || rect.top < 0 || rect.bottom > innerHeight)
            return hide();
        const rtl = getComputedStyle(field).direction === "rtl";
        const width = warning.isConnected ? 46 : 26;
        const outside = rtl ? rect.left - width - 4 : rect.right + 4;
        const top = Math.max(0, rect.top + (rect.height - 26) / 2);
        const clear = (x: number) =>
            !document.elementFromPoint(x, top + 13)?.closest("button,a,input,select,textarea,[role=button]");
        const room =
            outside >= 0 && outside + width <= innerWidth && clear(outside + 13) && clear(outside + width - 13);
        if (!room && rect.height < 26) return hide();
        const left = room ? outside : rtl ? rect.left + 6 : rect.right - width - 6;
        if (left < 0 || left + width > innerWidth) return hide();
        // Keep the launcher closest to the field edge. On narrow inputs keep
        // the warning clear of the center used for hit-testing before a fill.
        const warningFirst = room ? rtl : !rtl;
        const offset = warningFirst ? width - 26 : 0;
        host.style.setProperty("left", left + offset + "px", "important");
        host.style.setProperty("top", top + "px", "important");
        if (warning.isConnected) {
            const compact = !room && rect.width <= 104;
            warning.style.left = (warningFirst ? -20 : 28) + "px";
            warning.style.top = !compact ? "4px" : top >= 10 ? "-10px" : "18px";
        }
    };
    document.documentElement.append(host);
    const observer = new ResizeObserver(position);
    observer.observe(field);
    const changes = new MutationObserver(() => {
        updateWarning();
        position();
    });
    if (field.form && field.type === "password") {
        changes.observe(field.form, {
            subtree: true,
            childList: true,
            attributeFilter: ["method", "formmethod", "name", "type", "disabled", "form", "autocomplete"],
        });
    }
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    const frame = requestAnimationFrame(position);
    return () => {
        cancelAnimationFrame(frame);
        host.remove();
        observer.disconnect();
        changes.disconnect();
        window.removeEventListener("resize", position);
        window.removeEventListener("scroll", position, true);
    };
}
