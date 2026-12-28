import browser from "webextension-polyfill";
import appIcon from "!!raw-loader!assets/app-icon.svg";
import { mountSurface, Surface } from "./surface";
import { containsInput, detectLogin, loginAttributes, loginForms, onLoginAnimationEnd, sameTargets } from "./dom";
import { TotpLauncher } from "./totp-launcher";
import type { ShortcutTarget } from "./shortcut";
import type { SidebarTarget } from "./sidebar-target";
import type { LauncherLabels, SidebarDestination } from "./protocol";

// The launcher gets a shortcut availability flag, never account data or a count.
export function installInlineLauncher(sidebar: SidebarTarget, shortcuts: ShortcutTarget) {
    const setup = new TotpLauncher(
        createButton,
        fits,
        () => {
            closePicker();
            void browser.runtime
                .sendMessage({ type: "openFromField" })
                .then((view) => {
                    if (view === "sidebar") sidebar.showSuggestions();
                })
                .catch(() => {});
        },
        () => void refresh()
    );
    let labels: LauncherLabels | false = false;
    let generation = 0;
    let surface: Surface | undefined;
    let attempted: HTMLInputElement | undefined;
    let expansion = 0;
    const closePicker = () => {
        expansion++;
        surface?.close();
        surface = undefined;
    };
    const expand = async (field: HTMLInputElement, icon: HTMLButtonElement, clicked = false) => {
        if (
            (!clicked && attempted === field) ||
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
        const current = expansion;
        try {
            const token = await browser.runtime.sendMessage({ type: "beginInline" });
            if (
                current !== expansion ||
                attempted !== field ||
                !document.hasFocus() ||
                !field.matches(":focus") ||
                value !== field.value ||
                !icon.isConnected ||
                !icon.getBoundingClientRect().width ||
                !sameTargets(targets, detectLogin(field))
            )
                return;
            if (typeof token !== "string") {
                if (clicked) open(field);
                return;
            }
            surface = mountSurface(field, targets, token, icon, shortcuts, sidebar.connected, open, () => {
                surface = undefined;
            });
            // When there is no safe space for the frame, keep a deliberate
            // icon click useful. Focus alone never launches browser UI.
            if (clicked && !surface) open(field);
        } catch {
            // The extension may have been reloaded while waiting for the grant.
        }
    };
    let timer: number | undefined;
    const buttons = new Map<HTMLInputElement, ReturnType<typeof show>>();
    const changes = new MutationObserver((records) => {
        if (timer !== undefined) return;
        // Ignore unrelated animations on pages with no detected controls.
        if (buttons.size || records.some(({ type, target }) => type === "childList" || containsInput(target)))
            schedule();
    });
    const clear = () => {
        attempted = undefined;
        closePicker();
        changes.disconnect();
        clearTimeout(timer);
        timer = undefined;
        for (const button of buttons.values()) button.remove();
        buttons.clear();
    };

    const open = (field: HTMLInputElement, destination?: SidebarDestination) => {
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
        attempted = field;
        closePicker();
        if (labels.visibility === "focus") clear();
        // Preserve the click's user activation through the message to Chrome.
        const opened = browser.runtime.sendMessage({ type: "openFromField", destination });
        sidebar.restoreAfterOpen(field, targets, opened, destination);
    };

    const clickIcon = (field: HTMLInputElement) => {
        if (process.env.PL_EXTENSION_INLINE_PICKER !== "1" || !labels || !labels.expand) return open(field);
        const icon = buttons.get(field);
        if (!icon) return;
        if (surface?.host === icon.host) return closePicker();
        if (!field.matches(":focus")) field.focus({ preventScroll: true });
        void expand(field, icon.button, true);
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
            if (button) button.update();
            else buttons.set(field, show(field, labels, clickIcon, refresh));
            if (process.env.PL_EXTENSION_INLINE_PICKER === "1" && labels.expand === "focus") {
                void expand(field, buttons.get(field)!.button);
            }
        }
        if (labels.visibility === "always") {
            changes.observe(document, {
                subtree: true,
                childList: true,
                attributeFilter: loginAttributes,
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
        if (
            !next ||
            !next.open ||
            !labels ||
            next.visibility !== labels.visibility ||
            next.expand !== labels.expand ||
            next.open !== labels.open
        )
            clear();
        labels = next;
        setup.enable(labels && labels.setup);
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
                open,
                surface?.shortcut
            );
        },
        true
    );
    window.addEventListener("pagehide", dismiss, true);
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) void refresh();
        else schedule();
    });
    onLoginAnimationEnd(schedule);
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
            schedule();
        },
        true
    );
    document.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "Escape") {
                if (labels && labels.expand) closePicker();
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
    return { setup, refresh, closePicker, claim: (token: string) => surface?.claim(token) };
}

// Ignore our own overlay when checking for controls under the launcher.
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

function createButton(label: string) {
    const host = document.createElement("span");
    host.style.cssText =
        "all:initial!important;position:fixed!important;z-index:2147483647!important;width:26px!important;height:26px!important;overflow:visible!important;margin:0!important;padding:0!important;border:none!important;";
    const root = host.attachShadow({ mode: "closed" });
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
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
    return { host, button };
}

function show(
    field: HTMLInputElement,
    labels: LauncherLabels,
    open: (el: HTMLInputElement) => void,
    refresh: () => void
) {
    const { host, button } = createButton(labels.open);
    const width = 26;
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
        let left = inside ? inset : rtl ? rect.left - width - 4 : rect.right + 4;
        if (!inside && !fits(left, top, width, host)) {
            // A floating label may wrap both the input and a reveal control.
            // Stay next to the field and never cover the neighboring control.
            const label = field.closest("label")?.getBoundingClientRect();
            if (!label || label.top > rect.top || label.bottom < rect.bottom) return hide();
            const extension = rtl ? rect.left - label.left : label.right - rect.right;
            if (extension <= 0 || extension > 56) return hide();
            left = rtl ? label.left - width - 4 : label.right + 4;
            if (!fits(left, top, width, host)) return hide();
        }
        if (host.style.display === "none") host.style.removeProperty("display");
        if (host.style.left !== left + "px") host.style.setProperty("left", left + "px", "important");
        if (host.style.top !== top + "px") host.style.setProperty("top", top + "px", "important");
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
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    position();
    return {
        host,
        button,
        update: position,
        connected: () => host.isConnected,
        remove: () => {
            host.remove();
            observer.disconnect();
            changes.disconnect();
            field.removeEventListener("input", position);
            window.removeEventListener("resize", position);
            window.removeEventListener("scroll", position, true);
        },
    };
}
