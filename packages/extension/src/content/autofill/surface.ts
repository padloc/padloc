import browser from "webextension-polyfill";
import { detectLogin, sameTargets, supportsPasskeyAutofill, Targets } from "./dom";
import {
    framePath,
    isSidebarDestination,
    lifetime,
    type ShortcutAction,
    SidebarDestination,
    Values,
} from "../../lib/autofill/protocol";
import type { FillKey } from "../../lib/autofill/keys";
import { advanceAfterFill, matchesShortcut, shortcutAction, ShortcutTarget } from "./shortcut";
import { outline, placement, unchanged } from "./placement";

export interface Surface {
    host: HTMLElement;
    shortcut(field: HTMLInputElement, key: FillKey): void;
    claim(token: string):
        | {
              field: HTMLInputElement;
              targets: Targets;
              approved: () => boolean;
              acceptsPasskey: () => boolean;
              accepts: (values: Values, only?: "username" | "password") => boolean;
              advance: () => void;
          }
        | undefined;
    close(): void;
}

// The page sees a fixed-size host. The private channel carries lifecycle and
// hit-test messages only. Account metadata travels over the iframe's own port.
export function mountSurface(
    field: HTMLInputElement,
    targets: Targets,
    token: string,
    button: HTMLButtonElement,
    shortcuts: ShortcutTarget,
    sidebarOpen: boolean,
    open: (field: HTMLInputElement, destination?: SidebarDestination) => void,
    onClose: () => void
): Surface | undefined {
    if (
        typeof IntersectionObserverEntry === "undefined" ||
        !("isVisible" in IntersectionObserverEntry.prototype) ||
        !HTMLElement.prototype.showPopover ||
        document.fullscreenElement
    )
        return;
    const inputs = Object.values(targets) as HTMLInputElement[];
    const rects = inputs.map((el) => el.getBoundingClientRect());
    const root = button.getRootNode() as ShadowRoot;
    const host = root.host as HTMLElement;
    const anchor = button.getBoundingClientRect();
    const pos = placement(
        rects,
        anchor,
        document.documentElement.clientWidth,
        innerHeight,
        supportsPasskeyAutofill(field)
    );
    if (
        !pos ||
        Math.abs(anchor.width - 26) >= 1 ||
        Math.abs(anchor.height - 26) >= 1 ||
        !field.matches(":focus") ||
        !document.hasFocus()
    )
        return;
    const bounds = { ...pos, right: pos.left + pos.width, bottom: pos.top + pos.height };
    const url = location.href;
    // Promote the existing launcher, including its click target and icon.
    // The credentials UI remains in a stationary, separately verified frame.
    const paper = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    paper.style.cssText =
        "position:absolute;left:0;top:0;width:26px;height:26px;overflow:visible;pointer-events:none;z-index:-1";
    paper.setAttribute("aria-hidden", "true");
    shape.setAttribute("fill", dark ? "#181b22" : "#fff");
    shape.setAttribute("stroke", dark ? "#495361" : "#d5dfe2");
    shape.setAttribute("style", "filter:drop-shadow(0 3px 8px #16223724)");
    paper.append(shape);
    const original = button.style.cssText;
    const mark = button.querySelector("path")!;
    const frame = document.createElement("iframe");
    frame.title = "Padloc";
    frame.tabIndex = -1;
    frame.referrerPolicy = "no-referrer";
    // Keep the initial blank document out of the paint. The loaded frame and
    // its document root need matching color schemes for a transparent canvas.
    frame.style.cssText =
        "position:absolute;display:block;border:none;border-radius:13px;background:transparent;color-scheme:light dark;opacity:0";
    frame.style.left = pos.left - anchor.left + "px";
    frame.style.top = pos.top - anchor.top + "px";
    frame.style.width = pos.width + "px";
    frame.style.height = pos.height + "px";
    frame.src = browser.runtime.getURL(framePath);

    const channel = new MessageChannel();
    const events = new AbortController();
    const { signal } = events;
    let loaded = false,
        visible = false,
        connected = false,
        ready = false,
        claimed = false;
    let lastPoint: { x: number; y: number } | undefined;
    let passkey = false;
    let pageKey: FillKey | undefined;
    let action: ShortcutAction | undefined;
    let advance: (() => void) | undefined;
    let armTime = Infinity;
    let expansionStart: number | undefined;
    let allowedUntil = 0;
    let animation = 0;
    const deadline = Date.now() + lifetime;
    const close = () => {
        if (signal.aborted) return;
        events.abort();
        clearTimeout(startup);
        clearTimeout(expire);
        observer.disconnect();
        channel.port1.close();
        channel.port2.close();
        cancelAnimationFrame(animation);
        frame.remove();
        paper.remove();
        button.style.cssText = original;
        mark.style.removeProperty("fill");
        host.removeAttribute("popover");
        onClose();
    };
    const focused = () => document.activeElement === host && root.activeElement === frame;
    const clearAt = (x: number, y: number) =>
        document.elementFromPoint(x, y) === host && root.elementFromPoint(x, y) === frame;
    function intact() {
        if (
            signal.aborted ||
            !host.matches(":popover-open") ||
            host.parentNode !== document.documentElement ||
            document.fullscreenElement ||
            url !== location.href ||
            !document.hasFocus() ||
            document.visibilityState !== "visible" ||
            Date.now() >= deadline ||
            (!field.matches(":focus") && !focused())
        )
            return false;
        const box = frame.getBoundingClientRect();
        const style = getComputedStyle(host);
        if (
            !unchanged(button.getBoundingClientRect(), anchor) ||
            !unchanged(box, bounds) ||
            box.left < 0 ||
            box.top < 0 ||
            box.right > innerWidth ||
            box.bottom > innerHeight ||
            style.opacity !== "1" ||
            style.visibility !== "visible" ||
            style.transform !== "none" ||
            style.filter !== "none" ||
            style.clipPath !== "none" ||
            style.maskImage !== "none" ||
            style.scale !== "none" ||
            style.rotate !== "none" ||
            inputs.some((input, i) => !input.isConnected || !unchanged(input.getBoundingClientRect(), rects[i]))
        )
            return false;
        for (const x of [box.left + 10, box.left + box.width / 2, box.right - 10]) {
            for (const y of [box.top + 10, box.top + box.height / 2, box.bottom - 10]) if (!clearAt(x, y)) return false;
        }
        return true;
    }
    const approved = () =>
        !!lastPoint &&
        visible &&
        (pageKey ? field.matches(":focus") : focused()) &&
        performance.now() < allowedUntil &&
        intact() &&
        clearAt(lastPoint.x, lastPoint.y);
    const connect = () => {
        if (!loaded || !visible || connected || signal.aborted) return;
        if (!intact()) return close();
        connected = true;
        frame.contentWindow!.postMessage(
            {
                type: "padloc-inline",
                token,
                sidebarOpen,
                fieldKey: !!shortcutAction(targets, field, false),
                loginKey: !!shortcutAction(targets, field, true),
            },
            new URL(frame.src).origin,
            [channel.port2]
        );
    };
    const observer = new IntersectionObserver(
        (entries) => {
            const entry = entries[entries.length - 1] as IntersectionObserverEntry & { isVisible: boolean };
            visible = entry.isVisible && entry.intersectionRatio >= 0.999;
            if (!visible && connected) return close();
            connect();
        },
        { threshold: [0, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit
    );
    const startup = setTimeout(close, 3500);
    const expire = setTimeout(close, lifetime);
    channel.port1.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data === "close") return close();
        if (data === "unavailable" && pageKey && !lastPoint) {
            pageKey = undefined;
            return;
        }

        if (data === "ready" && claimed && !ready) {
            if (!visible || !intact()) return close();
            clearTimeout(startup);
            ready = true;
            return;
        }
        if (
            lastPoint ||
            data?.type !== "select" ||
            !ready ||
            (pageKey
                ? !field.matches(":focus") || data.key !== pageKey || performance.now() >= allowedUntil
                : !focused()) ||
            !visible ||
            performance.now() < armTime ||
            !intact()
        )
            return close();
        const box = frame.getBoundingClientRect();
        if (!(data.x > 0 && data.x < box.width && data.y > 0 && data.y < box.height)) return close();
        lastPoint = { x: box.left + data.x, y: box.top + data.y };
        if (!pageKey) allowedUntil = performance.now() + 3000;
        if (!approved()) return close();
        if (data.open) {
            const destination = data.open === "unlock" ? undefined : data.open;
            if (
                (destination !== undefined && !isSidebarDestination(destination)) ||
                pageKey ||
                !sameTargets(targets, detectLogin(field))
            )
                return close();
            field.focus({ preventScroll: true });
            if (field.matches(":focus") && intact()) open(field, destination);
            return close();
        }
        if (data.passkey === true) {
            if (
                pageKey ||
                data.key !== undefined ||
                field !== targets.username ||
                !supportsPasskeyAutofill(field) ||
                !sameTargets(targets, detectLogin(field))
            )
                return close();
            passkey = true;
        } else if (data.key !== undefined) {
            if (data.key !== "field" && data.key !== "login") return close();
            action = shortcutAction(targets, field, data.key === "login");
            if (!action || !sameTargets(targets, detectLogin(field))) return close();
            shortcuts.suppressRepeats();
            if (action !== "login") advance = advanceAfterFill(targets, field);
        }
        channel.port1.postMessage("approved");
    };
    frame.addEventListener(
        "load",
        () => {
            if (loaded) return close();
            loaded = true;
            frame.style.removeProperty("opacity");
            observer.observe(frame);
        },
        { signal }
    );
    // Start the clock on the first paintable frame. A busy page can delay
    // that frame, so never reveal the fixed-size UI on a separate timer.
    const expand = (now: number) => {
        if (expansionStart === undefined) {
            expansionStart = now;
            button.style.background = "transparent";
            button.style.borderColor = "transparent";
            button.style.boxShadow = "none";
            if (dark) mark.style.fill = "white";
            root.insertBefore(paper, button);
        }
        const progress = reduced ? 1 : Math.min(1, (now - expansionStart) / 220);
        shape.setAttribute("d", outline(anchor, bounds, 1 - Math.pow(1 - progress, 3)));
        if (progress === 1) {
            if (!visible) return close();
            armTime = Math.max(expansionStart + 275, performance.now() + 130);
            channel.port1.postMessage("reveal");
        }
    };
    const watch = (now: number) => {
        if (signal.aborted) return;
        if (!intact()) return close();
        animation = requestAnimationFrame(watch);
        if (ready && armTime === Infinity) expand(now);
    };
    window.addEventListener("pagehide", close, { signal });
    document.addEventListener("visibilitychange", close, { signal });
    document.addEventListener(
        "pointerdown",
        (e) => {
            if (e.target !== host) close();
        },
        { signal, capture: true }
    );
    document.addEventListener(
        "keydown",
        (e) => {
            if (!["Alt", "Shift", "Control", "Meta"].includes(e.key)) close();
        },
        { signal, capture: true }
    );
    field.addEventListener(
        "input",
        () => {
            if (!lastPoint) close();
        },
        { signal }
    );
    window.addEventListener("resize", close, { signal });
    window.addEventListener("scroll", close, { signal, capture: true });
    try {
        host.popover = "manual";
        root.append(frame);
        host.showPopover();
        animation = requestAnimationFrame(watch);
    } catch {
        close();
        return;
    }
    return {
        host,
        close,
        // Only forward the chord over this picker's private channel. The
        // selected item and its action IDs never enter the page document.
        shortcut(input, key) {
            if (!ready || !visible || lastPoint || pageKey || performance.now() < armTime) return;
            if (field !== input || !field.matches(":focus") || !intact() || !sameTargets(targets, detectLogin(field)))
                return close();
            if (!navigator.userActivation.isActive || !shortcutAction(targets, field, key === "login")) return;
            pageKey = key;
            allowedUntil = performance.now() + 3000;
            channel.port1.postMessage({ type: "shortcut", key });
        },
        claim(id) {
            if (token !== id || !connected || claimed || !visible || !intact()) return;
            const current = detectLogin(field);
            if (!field.matches(":focus") || !sameTargets(targets, current)) return;
            claimed = true;
            return {
                field,
                targets,
                approved,
                acceptsPasskey: () => passkey && focused() && sameTargets(targets, detectLogin(field)),
                accepts: (values, only) => !passkey && (!action || matchesShortcut(targets, action, values, only)),
                advance: () => {
                    if (advance && approved()) advance();
                },
            };
        },
    };
}
