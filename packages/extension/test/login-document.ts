import { JSDOM } from "jsdom";
import type { Runtime } from "webextension-polyfill";
import { SidebarTarget } from "../src/content/autofill/sidebar-target";

export function loginDocument() {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    let dom: JSDOM;
    beforeEach(() => {
        dom = new JSDOM('<form><input type="password"></form>', { url: "https://example.com/login" });
        for (const key of [
            "window",
            "AbortController",
            "Element",
            "document",
            "location",
            "HTMLFormElement",
            "HTMLInputElement",
            "ShadowRoot",
            "Event",
            "innerWidth",
            "innerHeight",
            "getComputedStyle",
        ]) {
            originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true });
        }
        dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
            return {
                left: 0,
                top: Array.from(document.querySelectorAll("input")).indexOf(this as HTMLInputElement) * 40,
                width: 150,
                height: 32,
            } as DOMRect;
        };
        document.elementFromPoint = (_, y) => document.querySelectorAll("input")[Math.floor(y / 40)] ?? null;
    });
    afterEach(() => {
        dom.window.close();
        originals.forEach((value, key) =>
            value ? Object.defineProperty(globalThis, key, value) : Reflect.deleteProperty(globalThis, key)
        );
    });
    return () => dom;
}

export function observeSidebar(target = new SidebarTarget()) {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    const messages: any[] = [];
    let disconnect!: () => void;
    let preview!: (message: unknown) => void;
    target.watch({
        onMessage: { addListener: (listener: typeof preview) => (preview = listener) },
        postMessage: (msg: unknown) => messages.push(msg),
        onDisconnect: { addListener: (listener: () => void) => (disconnect = listener) },
        disconnect: () => {},
    } as unknown as Runtime.Port);
    return { target, messages, disconnect, preview };
}
