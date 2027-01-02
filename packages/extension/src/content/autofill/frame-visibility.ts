import { visible, Targets } from "./dom";

// Only a fresh random challenge crosses the page boundary. No form data,
// document IDs, item information or authorization tokens are posted.
export function locateFrame(nonce: string, targets: Targets) {
    const points = Object.values(targets).map((input) => {
        const box = input.getBoundingClientRect();
        return [box.left + box.width / 2, box.top + box.height / 2];
    });
    parent.postMessage(nonce, location.ancestorOrigins[0]);
    return points;
}

// Register at document start. Consume the first browser-delivered event for
// each challenge before a page listener can relay it through a different frame.
const pending = new Map<string, (event: MessageEvent) => void>();
export function observeFrames() {
    window.addEventListener(
        "message",
        (event) => {
            if (!event.isTrusted || !pending.size || typeof event.data !== "string") return;
            const receive = pending.get(event.data);
            if (!receive) return;
            pending.delete(event.data);
            event.stopImmediatePropagation();
            receive(event);
        },
        true
    );
}

function unobscured(frame: HTMLIFrameElement) {
    // Hit testing alone cannot detect an overlay with pointer-events: none.
    return new Promise<boolean>((resolve) => {
        const observer = new IntersectionObserver(
            ([entry]) => {
                finish(
                    !!(entry as IntersectionObserverEntry & { isVisible?: boolean }).isVisible &&
                        entry.intersectionRatio >= 0.999
                );
            },
            { trackVisibility: true, delay: 100, threshold: [1] } as IntersectionObserverInit
        );
        const finish = (ok: boolean) => {
            clearTimeout(timer);
            observer.disconnect();
            resolve(ok);
        };
        const timer = setTimeout(() => finish(false), 500);
        observer.observe(frame);
    });
}

const checks = new Map<string, (points: number[][]) => Promise<boolean>>();
export function watchFrame(nonce: string, origin: string) {
    if (checks.size >= 12 || checks.has(nonce)) return false;
    let resolve: (frame?: HTMLIFrameElement) => void;
    const found = new Promise<HTMLIFrameElement | undefined>((done) => (resolve = done));
    const receive = (event: MessageEvent) => {
        const frame =
            event.origin === origin &&
            Array.from(document.querySelectorAll("iframe")).find((el) => el.contentWindow === event.source);
        resolve(frame || undefined);
    };
    pending.set(nonce, receive);
    const cleanup = () => {
        pending.delete(nonce);
        checks.delete(nonce);
        resolve();
    };
    const timer = setTimeout(cleanup, 750);
    checks.set(nonce, async (points) => {
        checks.delete(nonce);
        const frame = await found;
        clearTimeout(timer);
        cleanup();
        if (
            !frame ||
            !(await unobscured(frame)) ||
            frame.hasAttribute("sandbox") ||
            frame.hasAttribute("srcdoc") ||
            !visible(frame)
        )
            return false;
        const box = frame.getBoundingClientRect();
        if (Math.abs(box.width - frame.offsetWidth) > 1 || Math.abs(box.height - frame.offsetHeight) > 1) return false;
        return points.every(
            ([x, y]) =>
                x > 0 &&
                y > 0 &&
                x < frame.clientWidth &&
                y < frame.clientHeight &&
                document.elementFromPoint(box.left + frame.clientLeft + x, box.top + frame.clientTop + y) === frame
        );
    });
    return true;
}

export function verifyVisible(nonce: string, points: number[][]) {
    return checks.get(nonce)?.(points) ?? Promise.resolve(false);
}
