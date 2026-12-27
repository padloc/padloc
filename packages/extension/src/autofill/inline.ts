import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { mountSurface, Surface } from "./surface";
import { detectLogin, loginForms, sameTargets } from "./dom";
import { shortcutAction, ShortcutTarget } from "./shortcut";
import type { SidebarTarget } from "./sidebar-target";
import type { LauncherLabels } from "./protocol";

// The launcher gets a shortcut availability flag, never account data or a count.
export function installInlineLauncher(sidebar: SidebarTarget, shortcuts: ShortcutTarget) {
    let labels: LauncherLabels | false = false;
    let generation = 0;
    let surface: Surface | undefined;
    let attempted: HTMLInputElement | undefined;
    const closePicker = () => {
        surface?.close();
        surface = undefined;
    };
    const expand = async (field: HTMLInputElement, icon: HTMLButtonElement, multiple: boolean) => {
        if (
            attempted === field ||
            !document.hasFocus() ||
            !field.matches(":focus") ||
            !icon.getBoundingClientRect().width
        )
            return;
        const targets = detectLogin(field);
        if (!targets) return;
        const value = field.value;
        attempted = field;
        closePicker();
        try {
            const token = await browser.runtime.sendMessage({ type: "beginInline" });
            if (
                typeof token !== "string" ||
                attempted !== field ||
                value !== field.value ||
                !icon.isConnected ||
                !icon.getBoundingClientRect().width ||
                !sameTargets(targets, detectLogin(field))
            )
                return;
            surface = mountSurface(field, targets, token, icon, multiple, () => {
                surface = undefined;
                if (labels && labels.visibility === "focus" && !field.matches(":focus")) {
                    buttons.get(field)?.remove();
                    buttons.delete(field);
                }
            });
        } catch {
            // A blocked frame leaves the regular launcher available.
        }
    };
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
        closePicker();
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
        const targets = detectLogin(field);
        if (!field.matches(":focus") || !document.hasFocus() || !targets || !Object.values(targets).includes(field))
            return;
        closePicker();
        if (labels.visibility === "focus") clear();
        // Preserve the click's user activation through the message to Chrome.
        sidebar.restoreAfterOpen(field, targets, browser.runtime.sendMessage({ type: "openFromField" }));
    };

    const update = () => {
        timer = undefined;
        if (!labels || document.visibilityState !== "visible") return clear();
        if (surface && document.activeElement === surface.host) return;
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
                if (surface?.host === button.host) closePicker();
                button.remove();
                buttons.delete(field);
            }
        }
        for (const field of fields) {
            const button = buttons.get(field);
            if (button) button.update(labels.shortcuts);
            else buttons.set(field, show(field, labels, open, refresh));
            if (process.env.PL_EXTENSION_INLINE_PICKER === "1") {
                void expand(field, buttons.get(field)!.button, !labels.shortcuts);
            }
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
    window.addEventListener(
        "keydown",
        (event) => {
            shortcuts.keydown(
                event,
                labels && labels.shortcuts
                    ? (token, action) => browser.runtime.sendMessage({ type: "fillShortcut", token, action })
                    : undefined,
                open
            );
        },
        true
    );
    window.addEventListener("pagehide", dismiss, true);
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) void refresh();
    });
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const blur = () => {
        // Focus may move from the page into the picker. Let the surface
        // check that transition before removing the button it lives in.
        if (surface) return;
        if (labels && labels.visibility === "focus") dismiss();
    };
    window.addEventListener("blur", blur);
    window.addEventListener("focus", refresh);
    document.addEventListener(
        "focusout",
        () => {
            attempted = undefined;
            blur();
        },
        true
    );
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape") {
                if (surface) closePicker();
                else dismiss();
            }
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
    return { refresh, closePicker, claim: (token: string) => surface?.claim(token) };
}

// Ignore our own overlay when checking for controls under the launcher or hints.
function fits(left: number, top: number, width: number, host: HTMLElement, field?: HTMLInputElement) {
    if (left < 0 || left + width > innerWidth || top + 26 > innerHeight) return false;
    for (const x of [left + 4, left + width / 2, left + width - 4]) {
        for (const y of [top + 5, top + 13, top + 21]) {
            let hit = document.elementsFromPoint(x, y).find((el) => el !== host);
            for (let depth = 0; hit?.shadowRoot && depth < 10; depth++) {
                const inner = hit.shadowRoot.elementFromPoint(x, y);
                if (!inner || inner === hit) break;
                hit = inner;
            }
            if (
                field
                    ? hit !== field
                    : !hit ||
                      hit.closest(
                          "button,a,input,select,textarea,[role=button],[tabindex]:not([tabindex='-1']),iframe,img,video"
                      )
            )
                return false;
        }
    }
    return true;
}

function show(
    field: HTMLInputElement,
    labels: LauncherLabels,
    open: (el: HTMLInputElement) => void,
    refresh: () => void
) {
    const host = document.createElement("span");
    host.style.cssText =
        "all:initial!important;position:fixed!important;z-index:2147483647!important;width:26px!important;height:26px!important;overflow:visible!important;margin:0!important;padding:0!important;border:none!important;";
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
    const hints = document.createElement("span");
    hints.setAttribute("aria-hidden", "true");
    hints.style.cssText =
        "position:absolute;top:2px;height:22px;display:none;align-items:center;gap:8px;white-space:nowrap;pointer-events:none;user-select:none;z-index:-1;box-sizing:border-box;font:500 11px/1 system-ui;color:#186d68;background:#f1fbfa;border:1px solid #9ed5d1;border-radius:6px;direction:ltr";
    const mac = /Mac/.test(navigator.platform);
    const keyHint = (label: string, keys: string) => {
        const part = document.createElement("span");
        const kbd = document.createElement("kbd");
        kbd.style.cssText = "font:600 12px/1 system-ui;margin-inline-start:4px";
        kbd.textContent = keys;
        part.append(label, kbd);
        hints.append(part);
        return part;
    };
    keyHint(labels.fieldLabel, mac ? "⌥↵" : "Alt+↵");
    const full = keyHint(labels.loginLabel, mac ? "⌥⇧↵" : "Alt+⇧+↵");
    root.prepend(hints);
    const hideHints = () => {
        hints.style.display = "none";
    };
    let lastInside: boolean | undefined;
    let shortcutsEnabled = labels.shortcuts;
    const width = 26;
    const positionHints = (inside: boolean, left: number, top: number) => {
        if (!shortcutsEnabled || field.value || !document.hasFocus() || !field.matches(":focus")) return hideHints();
        const targets = detectLogin(field);
        if (!targets || !shortcutAction(targets, field, false)) return hideHints();
        full.hidden = !shortcutAction(targets, field, true);
        const entering = lastInside !== inside || hints.style.display === "none";
        hints.style.padding = inside ? "0 10px 0 7px" : "0 7px 0 10px";
        hints.style.right = inside ? "22px" : "auto";
        hints.style.left = inside ? "auto" : "22px";
        hints.style.display = "flex";
        const size = hints.offsetWidth;
        const x = inside ? left - size + 4 : left + width - 4;
        if (
            (inside && x < field.getBoundingClientRect().left + 14) ||
            !fits(x, top, size, host, inside ? field : undefined)
        )
            return hideHints();
        lastInside = inside;
        if (entering && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
            hints.animate?.(
                [
                    {
                        clipPath: inside ? "inset(0 0 0 100%)" : "inset(0 100% 0 0)",
                        transform: "translateX(" + (inside ? 10 : -10) + "px)",
                        opacity: 0,
                    },
                    { clipPath: "inset(0)", transform: "translateX(0)", opacity: 1 },
                ],
                { duration: 170, easing: "ease-out" }
            );
        }
    };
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
    const hide = () => {
        if (host.style.display !== "none") host.style.setProperty("display", "none", "important");
    };
    const position = () => {
        const rect = field.getBoundingClientRect();
        if (!field.isConnected || rect.width < 85 || rect.height < 16 || rect.top < 0 || rect.bottom > innerHeight)
            return hide();
        const rtl = getComputedStyle(field).direction === "rtl";
        const top = Math.max(0, rect.top + (rect.height - 26) / 2);
        const inset = rtl ? rect.left + 6 : rect.right - width - 6;
        // Keep the center clear for the visibility check immediately before a fill.
        const inside = rect.height >= 26 && rect.width / 2 > width + 6 && fits(inset, top, width, host, field);
        const left = inside ? inset : rtl ? rect.left - width - 4 : rect.right + 4;
        if (!inside && !fits(left, top, width, host)) return hide();
        if (host.style.display === "none") host.style.removeProperty("display");
        if (host.style.left !== left + "px") host.style.setProperty("left", left + "px", "important");
        if (host.style.top !== top + "px") host.style.setProperty("top", top + "px", "important");
        positionHints(inside, left, top);
    };
    document.documentElement.append(host);
    const observer = new ResizeObserver(position);
    observer.observe(field);
    const changes = new MutationObserver(position);
    const container = field.form || field.parentElement;
    if (container) {
        changes.observe(container, {
            subtree: true,
            childList: true,
            attributeFilter: ["name", "type", "disabled", "form", "autocomplete", "class", "style", "hidden"],
        });
    }
    field.addEventListener("input", position);
    field.addEventListener("blur", hideHints);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    position();
    return {
        host,
        button,
        update: (enabled: boolean) => {
            shortcutsEnabled = enabled;
            position();
        },
        connected: () => host.isConnected,
        remove: () => {
            host.remove();
            observer.disconnect();
            changes.disconnect();
            field.removeEventListener("input", position);
            field.removeEventListener("blur", hideHints);
            window.removeEventListener("resize", position);
            window.removeEventListener("scroll", position, true);
        },
    };
}
