import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { detectLogin, Targets, urlRisk } from "./dom";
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
                dismiss = show(field, targets, labels, hide, open);
            } catch {
                /* The extension may have been reloaded. */
            }
        },
        true
    );
}

function show(
    field: HTMLInputElement,
    targets: Targets,
    labels: LauncherLabels,
    hide: () => void,
    open: (el: HTMLInputElement) => void
) {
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
    warning.id = "url-warning";
    warning.setAttribute("role", "status");
    warning.style.cssText =
        "position:fixed;pointer-events:none;box-sizing:border-box;width:max-content;max-width:min(212px,calc(100vw - 16px));padding:4px 8px;border-radius:7px;border:1px solid #d59b37;background:#fff2cf;color:#603900;font:500 12px/1.25 system-ui;text-align:start;overflow-wrap:anywhere;box-shadow:0 2px 6px #0002";
    const updateWarning = () => {
        const risk = urlRisk(targets);
        if (risk && !warning.isConnected) {
            warning.textContent = "⚠ " + labels[risk];
            warning.dir = "auto";
            root.append(warning);
            button.setAttribute("aria-describedby", warning.id);
        } else if (!risk) {
            warning.remove();
            button.removeAttribute("aria-describedby");
        }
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
        if (warning.isConnected) {
            const { width, height } = warning.getBoundingClientRect();
            const right = Math.max(left + 26, rect.right) + 6;
            const before = Math.min(left, rect.left) - width - 6;
            // Stay inside the field's column when there is room beside its
            // label. Adjacent columns can contain other sign-in options.
            const above = rect.width >= width + 160 && rect.top >= height + 8;
            const fitsRight = !above && right + width <= innerWidth - 8;
            const fitsLeft = !above && before >= 8;
            const x =
                fitsRight && (!rtl || !fitsLeft) ? right : fitsLeft ? before : rtl ? rect.left : rect.right - width;
            const y =
                fitsRight || fitsLeft
                    ? top + 13 - height / 2
                    : rect.top >= height + 8
                    ? rect.top - height - 4
                    : rect.bottom + 6;
            warning.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + "px";
            warning.style.top = Math.max(4, Math.min(y, innerHeight - height - 4)) + "px";
        }
    };
    document.documentElement.append(host);
    const observer = new ResizeObserver(position);
    observer.observe(field);
    const changes = new MutationObserver(() => {
        updateWarning();
        position();
    });
    if (field.form && (targets.password || targets.totp)) {
        changes.observe(field.form, {
            subtree: true,
            childList: true,
            attributeFilter: ["method", "formmethod", "name", "type", "disabled", "form"],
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
