import browser from "webextension-polyfill";
import { detectLogin, sameTargets, Targets } from "./dom";
import { framePath, lifetime } from "./protocol";
import { placement, unchanged } from "./placement";

export interface Surface {
    claim(token: string): { field: HTMLInputElement; targets: Targets; approved: () => boolean } | undefined;
    close(): void;
}

// The page sees a fixed-size host. The private channel carries lifecycle and
// hit-test messages only. Account metadata travels over the iframe's own port.
export function mountSurface(
    field: HTMLInputElement,
    targets: Targets,
    token: string,
    button: HTMLElement,
    multiple: boolean,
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
    const anchor = button.getBoundingClientRect();
    const pos = placement(rects, anchor, document.documentElement.clientWidth, innerHeight, multiple);
    if (!pos || !field.matches(":focus") || !document.hasFocus()) return;
    const bounds = { ...pos, right: pos.left + pos.width, bottom: pos.top + pos.height };
    const url = location.href;
    const host = document.createElement("div");
    host.popover = "manual";
    host.style.cssText =
        "all:initial!important;display:block!important;position:fixed!important;inset:auto!important;margin:0!important;padding:0!important;border:none!important;pointer-events:auto!important;background:transparent!important;border-radius:14px!important;";
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        host.style.setProperty("transition", "box-shadow 130ms ease-out 90ms", "important");
    for (const [key, value] of Object.entries(pos)) host.style.setProperty(key, value + "px", "important");
    const root = host.attachShadow({ mode: "closed" });
    const frame = document.createElement("iframe");
    frame.title = "Padloc";
    frame.tabIndex = -1;
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "display:block;width:100%;height:100%;border:none;border-radius:14px;background:transparent;";
    frame.src = browser.runtime.getURL(framePath);
    root.append(frame);
    const channel = new MessageChannel();
    const events = new AbortController();
    const { signal } = events;
    let loaded = false,
        visible = false,
        connected = false,
        ready = false,
        claimed = false;
    let lastPoint: { x: number; y: number } | undefined;
    let armTime = Infinity;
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
        host.remove();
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
        focused() &&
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
                x: anchor.left + anchor.width / 2 - pos.left,
                y: anchor.top + anchor.height / 2 - pos.top,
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

        if (data === "ready" && claimed && !ready) {
            if (!visible || !intact()) return close();
            clearTimeout(startup);
            ready = true;
            armTime = performance.now() + 250;
            host.style.setProperty("box-shadow", "0 6px 24px #16223726, 0 2px 6px #16223714", "important");
            return;
        }
        if (
            lastPoint ||
            data?.type !== "select" ||
            !ready ||
            !focused() ||
            !visible ||
            performance.now() < armTime ||
            !intact()
        )
            return close();
        const box = frame.getBoundingClientRect();
        if (!(data.x > 0 && data.x < box.width && data.y > 0 && data.y < box.height)) return close();
        lastPoint = { x: box.left + data.x, y: box.top + data.y };
        allowedUntil = performance.now() + 3000;
        if (!approved()) return close();
        channel.port1.postMessage("approved");
    };
    frame.addEventListener(
        "load",
        () => {
            if (loaded) return close();
            loaded = true;
            connect();
        },
        { signal }
    );
    const watch = () => {
        if (signal.aborted) return;
        if (!intact()) return close();
        animation = requestAnimationFrame(watch);
    };
    window.addEventListener("pagehide", close, { signal });
    document.addEventListener("visibilitychange", close, { signal });
    document.addEventListener("pointerdown", close, { signal, capture: true });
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
        document.documentElement.append(host);
        host.showPopover();
        observer.observe(frame);
        animation = requestAnimationFrame(watch);
    } catch {
        close();
        return;
    }
    return {
        close,
        claim(id) {
            if (token !== id || !connected || claimed || !visible || !intact()) return;
            const current = detectLogin(field);
            if (!field.matches(":focus") || !sameTargets(targets, current)) return;
            claimed = true;
            return { field, targets, approved };
        },
    };
}
