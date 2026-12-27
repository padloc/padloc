import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { detectLogin, loginForms, passwordUrlRisk } from "./dom";
import type { LauncherLabels } from "./protocol";

// The launcher knows nothing about vault matches and cannot authorize a fill.
export function installInlineLauncher() {
    let labels: LauncherLabels | false = false;
    let generation = 0;
    let timer: number | undefined;
    const buttons = new Map<HTMLInputElement, ReturnType<typeof show>>();
    const changes = new MutationObserver((records) => {
        if (timer !== undefined) return;
        // Ignore unrelated animations on pages with no detected controls.
        if (
            buttons.size ||
            records.some(
                ({ type, target }) =>
                    type === "childList" ||
                    (target instanceof Element && (target.matches("input") || target.querySelector("input")))
            )
        )
            schedule();
    });
    const clear = () => {
        changes.disconnect();
        clearTimeout(timer);
        timer = undefined;
        for (const button of buttons.values()) button.remove();
        buttons.clear();
    };

    const open = (field: HTMLInputElement) => {
        if (!labels || !buttons.has(field)) return;
        // An always-visible icon can be clicked before focus, even on a page
        // with several forms. Bind to that field and check for focus redirects.
        if (!field.matches(":focus") && labels.visibility === "always") {
            if (!Object.values(detectLogin(field) || {}).includes(field)) return;
            field.focus({ preventScroll: true });
        }
        if (
            !field.matches(":focus") ||
            !document.hasFocus() ||
            !Object.values(detectLogin(field) || {}).includes(field)
        )
            return;
        if (labels.visibility === "focus") clear();
        // Preserve the click's user activation through the message to Chrome.
        void browser.runtime.sendMessage({ type: "openFromField" }).catch(() => {});
    };

    const update = () => {
        timer = undefined;
        if (!labels || document.visibilityState !== "visible") return clear();
        const fields = new Set<HTMLInputElement>();
        if (labels.visibility === "always") {
            for (const targets of loginForms()) {
                for (const field of Object.values(targets)) fields.add(field);
            }
        } else if (document.hasFocus()) {
            let field = document.activeElement;
            while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
            if (field instanceof HTMLInputElement && Object.values(detectLogin(field) || {}).includes(field))
                fields.add(field);
        }

        // Do not observe our own DOM writes or recreate icons under the pointer.
        changes.disconnect();
        for (const [field, button] of buttons) {
            if (!fields.has(field) || !button.connected()) {
                button.remove();
                buttons.delete(field);
            }
        }
        for (const field of fields) {
            const button = buttons.get(field);
            if (button) button.position();
            else buttons.set(field, show(field, labels, open, refresh));
        }
        if (labels.visibility === "always") {
            changes.observe(document, {
                subtree: true,
                childList: true,
                attributeFilter: [
                    "type",
                    "autocomplete",
                    "form",
                    "action",
                    "formaction",
                    "disabled",
                    "readonly",
                    "hidden",
                    "aria-hidden",
                    "class",
                    "style",
                ],
            });
        }
    };
    const schedule = () => {
        if (labels && labels.visibility === "always" && timer === undefined) timer = window.setTimeout(update, 100);
    };
    const refresh = async () => {
        const id = ++generation;
        let next: LauncherLabels | false = false;
        try {
            if (document.visibilityState === "visible")
                next = await browser.runtime.sendMessage({ type: "inlineLabel" });
        } catch {
            // The extension may have been reloaded.
        }
        if (id !== generation) return;
        if (!next || !next.open || !labels || next.visibility !== labels.visibility || next.open !== labels.open)
            clear();
        labels = next;
        clearTimeout(timer);
        update();
    };
    const dismiss = () => {
        generation++;
        labels = false;
        clear();
    };
    window.addEventListener("pagehide", dismiss, true);
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) void refresh();
    });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const blur = () => {
        if (labels && labels.visibility === "focus") dismiss();
    };
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refresh);
    document.addEventListener("focusout", blur, true);
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape") dismiss();
        },
        true
    );
    document.addEventListener(
        "focusin",
        (event) => {
            const field = event.composedPath()[0];
            if (
                field instanceof HTMLInputElement &&
                ["text", "email", "tel", "password", "number"].includes(field.type)
            )
                void refresh();
        },
        true
    );
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", refresh, { once: true });
    else void refresh();
    return refresh;
}

function show(
    field: HTMLInputElement,
    labels: LauncherLabels,
    open: (el: HTMLInputElement) => void,
    refresh: () => void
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
    // Refresh the document grant if Chrome has suspended the worker since page load.
    button.addEventListener("pointerenter", (e) => {
        if (e.isTrusted) refresh();
    });
    button.addEventListener("click", (e) => {
        if (!e.isTrusted || !document.hasFocus() || !host.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = button.getBoundingClientRect();
        if (document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) !== host) return;
        open(field);
    });
    const hide = () => host.style.setProperty("display", "none", "important");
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
        if (host.style.display === "none") host.style.removeProperty("display");
        if (host.style.left !== left + offset + "px") host.style.setProperty("left", left + offset + "px", "important");
        if (host.style.top !== top + "px") host.style.setProperty("top", top + "px", "important");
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
    position();
    return {
        position,
        connected: () => host.isConnected,
        remove: () => {
            host.remove();
            observer.disconnect();
            changes.disconnect();
            window.removeEventListener("resize", position);
            window.removeEventListener("scroll", position, true);
        },
    };
}
