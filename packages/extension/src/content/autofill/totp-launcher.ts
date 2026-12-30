import type { TotpSetup } from "../../lib/autofill/protocol";
import { visible } from "./dom";

type Source = HTMLElement | SVGSVGElement;
const setupHint = /authenticator|totp|two[- ](?:factor|step)|2fa|multi[- ]factor/i;
const keyHint = /(?:setup|secret|totp|authenticator)[-_ ]?key|(?:totp|otp)[-_ ]?secret/i;
const selector =
    'a[href^="otpauth://totp/" i], img, canvas, svg, code, pre, input[readonly][type="text"], input[readonly]:not([type])';

// Only look at labels and nearby instructions. Never inspect a key, image
// pixels or an input value during discovery.
export function setupCandidate(el: Source) {
    if (!el.matches(selector)) return false;
    if (el.localName === "a") return true;
    const label = ["id", "class", "alt", "title", "aria-label"]
        .map((name) => el.getAttribute(name)?.slice(0, 200))
        .join(" ");
    const manual = el.matches("input,code,pre");
    if (manual && !keyHint.test(label)) return false;
    const { width, height } = el.getBoundingClientRect();
    if (!manual && (width < 72 || width > 640 || Math.abs(width - height) > width * 0.12)) return false;
    if (setupHint.test(label) || (manual && /setup[-_ ]?key|otp[-_ ]?secret/i.test(label))) return true;
    let parent = el.parentElement;
    for (let depth = 0; parent && depth < 3 && !parent.matches("body,html"); depth++, parent = parent.parentElement) {
        const hints = parent.querySelectorAll("h1,h2,h3,h4,legend,p,label");
        if (hints.length > 12) break;
        for (const hint of Array.from(hints)) {
            if (hint.closest("[hidden],[aria-hidden=true]")) continue;
            for (const node of Array.from(hint.childNodes).slice(0, 8)) {
                if (node.nodeType === 3 && setupHint.test(node.nodeValue?.slice(0, 300) || "")) return true;
            }
        }
    }
    return false;
}

// Rasterize only the selected graphic. Never load a URL, serialize active
// SVG markup or take a screenshot. A tainted canvas fails closed.
function snapshot(el: Source): string {
    try {
        if (el.localName === "a") return el.getAttribute("href")?.slice(0, 2049) || "";
        if (el instanceof HTMLInputElement) return el.value.slice(0, 257);
        if (el.matches("pre,code")) return el.textContent?.slice(0, 257) || "";
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 540;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, 540, 540);
        if (el instanceof SVGSVGElement) {
            const box = el.getBoundingClientRect();
            const shapes = el.querySelectorAll("path,rect");
            if (shapes.length > 4096) return "";
            let remaining = 128000;
            for (const shape of Array.from(shapes)) {
                if (!(shape instanceof SVGGraphicsElement)) return "";
                const m = shape.getScreenCTM();
                if (!m) return "";
                const x = 540 / box.width,
                    y = 540 / box.height;
                ctx.setTransform(m.a * x, m.b * y, m.c * x, m.d * y, (m.e - box.left) * x, (m.f - box.top) * y);
                const style = getComputedStyle(shape);
                if (style.display === "none" || style.visibility !== "visible") continue;
                const d = shape.getAttribute("d") || "";
                if ((remaining -= d.length) < 0) return "";
                const path = new Path2D(d);
                if (shape instanceof SVGRectElement) {
                    const { x, y, width, height } = shape.getBBox();
                    path.rect(x, y, width, height);
                }
                if (style.fill !== "none") {
                    ctx.fillStyle = style.fill;
                    ctx.fill(path);
                }
                if (style.stroke !== "none") {
                    ctx.lineWidth = parseFloat(style.strokeWidth);
                    ctx.strokeStyle = style.stroke;
                    ctx.stroke(path);
                }
            }
        } else if (el instanceof HTMLImageElement || el instanceof HTMLCanvasElement) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(el, 0, 0, 540, 540);
        } else return "";
        return canvas.toDataURL();
    } catch {
        return "";
    }
}

export class TotpLauncher {
    private icon?: { host: HTMLElement; button: HTMLButtonElement };
    private target?: Source;
    private timer?: number;
    private observer = new MutationObserver(() => this.schedule());
    private pending?: { source: Source; url: string; expires: number; token: string; value: string; read: boolean };

    constructor(
        private create: (label: string) => { host: HTMLElement; button: HTMLButtonElement },
        private fits: (left: number, top: number, width: number, host: HTMLElement) => boolean,
        private open: () => void,
        private refresh: () => void
    ) {
        window.addEventListener("pagehide", () => this.enable(false), true);
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) this.enable(false);
        });
    }

    enable(label: string | false) {
        if (!label) {
            clearTimeout(this.timer);
            this.timer = undefined;
            this.pending = this.target = undefined;
            this.icon?.host.remove();
            this.icon = undefined;
            this.observer.disconnect();
            document.removeEventListener("load", this.loaded, true);
            window.removeEventListener("scroll", this.schedule, true);
            window.removeEventListener("resize", this.schedule);
            return;
        }
        if (!this.icon) {
            const { button } = (this.icon = this.create(label));
            button.addEventListener("mousedown", (event) => event.preventDefault());
            button.addEventListener("pointerenter", (event) => {
                if (event.isTrusted) this.refresh();
            });
            button.addEventListener("click", this.click);
            this.observer.observe(document.documentElement, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: ["hidden", "aria-hidden", "class", "aria-label", "alt", "src", "href"],
            });
            document.addEventListener("load", this.loaded, true);
            window.addEventListener("scroll", this.schedule, true);
            window.addEventListener("resize", this.schedule);
        }
        this.schedule();
    }

    private loaded = (event: Event) => {
        if (event.target instanceof HTMLImageElement) this.schedule();
    };

    private schedule = () => {
        if (this.timer !== undefined) return;
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            if (!this.icon || document.hidden) return;
            const { host } = this.icon;
            const candidates = document.querySelectorAll<Source>(selector);
            for (let i = 0; i < Math.min(200, candidates.length); i++) {
                const el = candidates[i];
                if (!setupCandidate(el) || !visible(el)) continue;
                const { left, right, top, bottom } = el.getBoundingClientRect();
                const y = Math.max(0, Math.min(innerHeight - 26, top + (bottom - top - 26) / 2));
                const x = [right + 6, left - 32].find((x) => this.fits(x, y, 26, host));
                if (x === undefined) continue;
                this.target = el;
                host.style.setProperty("left", x + "px", "important");
                host.style.setProperty("top", y + "px", "important");
                if (!host.isConnected) document.documentElement.append(host);
                return;
            }
            this.target = undefined;
            host.remove();
        }, 150);
    };

    private click = (event: MouseEvent) => {
        const source = this.target;
        if (
            !event.isTrusted ||
            !navigator.userActivation?.isActive ||
            !document.hasFocus() ||
            !source ||
            !this.icon ||
            !visible(source) ||
            !setupCandidate(source) ||
            !visible(this.icon.host)
        )
            return;
        const rect = this.icon.host.getBoundingClientRect();
        const box = source.getBoundingClientRect();
        if (
            Math.min(Math.abs(rect.left - box.right - 6), Math.abs(rect.right - box.left + 6)) > 1 ||
            Math.abs(rect.top + 13 - (box.top + box.bottom) / 2) > 13
        )
            return;
        event.preventDefault();
        event.stopPropagation();
        const token = crypto.randomUUID();
        this.pending = {
            source,
            token,
            url: location.href,
            expires: Date.now() + 60000,
            read: false,
            value: snapshot(source),
        };
        window.setTimeout(() => {
            if (this.pending?.token === token) this.pending = undefined;
        }, 60000);
        this.open();
    };

    private current(url: string) {
        const entry = this.pending;
        if (
            entry &&
            !document.hidden &&
            location.href === url &&
            self.origin === location.origin &&
            entry.url === url &&
            Date.now() < entry.expires &&
            entry.source.isConnected &&
            setupCandidate(entry.source) &&
            visible(entry.source)
        )
            return entry;
    }

    read(url: string): TotpSetup | undefined {
        const entry = this.current(url);
        if (!entry || entry.read) return;
        entry.read = true;
        const { token, expires, value, source } = entry;
        return { token, expires, value, manual: source.matches("pre,code,input") };
    }

    confirm(url: string, token: string) {
        const entry = this.current(url);
        if (!entry?.read || entry.token !== token) return false;
        this.pending = undefined;
        return !!entry.value && entry.value === snapshot(entry.source);
    }
}
