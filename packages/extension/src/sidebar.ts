import { children, documentTarget } from "./autofill/frame-navigation";
import type { LoginFrame } from "./autofill/protocol";
import { pickerOrigin } from "./autofill/options";
import "@padloc/app/src/elements/icon";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { html, nothing } from "lit";
import { translate as $l } from "@padloc/locale/src/translate";
import { createViewSwitcher } from "./view";
import { chromiumSidePanel } from "./autofill/side-panel";
import type { LoginAction } from "@padloc/core/src/credential-selection";
import {
    fieldPort,
    FieldFocus,
    isFieldFocus,
    isSidebarDestination,
    SidebarNavigation,
    sidebarPath,
} from "./autofill/protocol";

export const isSidebar = location.pathname === "/" + sidebarPath;
const current = isSidebar ? "sidebar" : "popup";
const chromium = process.env.PL_EXTENSION_BROWSER === "chromium" ? chromiumSidePanel : undefined;
const supported =
    !location.search &&
    !!(chromium?.open || (process.env.PL_EXTENSION_BROWSER === "firefox" && browser.sidebarAction?.open));
export const extensionView = supported
    ? createViewSwitcher(browser, current, chromium, () => window.close())
    : undefined;

export function viewButton(wide = false) {
    if (!extensionView || location.search || (wide && !isSidebar)) return nothing;
    const label = isSidebar ? $l("Open in popup") : $l("Open in sidebar");
    const open = async (e: MouseEvent) => {
        if (!e.isTrusted) return;
        const button = e.currentTarget as HTMLElement;
        try {
            await extensionView.open(isSidebar ? "popup" : "sidebar");
        } catch {
            button.title = $l("Retry");
            button.focus();
        }
    };
    if (wide)
        return html`<pl-button
            class="menu-footer-button menu-footer-action round wide-only"
            title=${label}
            .label=${label}
            @click=${open}
        >
            <pl-icon icon="popup" class="menu-footer-button-icon"></pl-icon>
        </pl-button>`;
    return html`<button type="button" title=${label} aria-label=${label} @click=${open}>
        <pl-icon icon=${isSidebar ? "popup" : "sidebar"}></pl-icon>
    </button>`;
}

// One subscription per eligible document. Switching tabs or navigating drops
// the previous field immediately, even when both pages have the same URL.
export class Sidebar {
    private connection?: Runtime.Port;
    private subscriptions = new Map<Runtime.Port, FieldFocus | undefined>();
    private documents = new Set<string>();
    private tab?: Tabs.Tab;
    private selected?: string;
    private navigation = process.env.PL_EXTENSION_BROWSER === "chromium" ? browser.webNavigation : undefined;

    private frameLoaded = (info: { tabId: number; parentFrameId?: number }) => {
        if (this.tab && info.tabId === this.tabId && info.parentFrameId === 0) void this.subscribeChildren(this.tab);
    };

    private async subscribeChildren(tab: Tabs.Tab) {
        const generation = this.generation;
        const frames = await children(tab);
        if (this.generation !== generation || this.closed || frames.length > 8) return;
        for (const frame of frames) {
            if (!this.documents.has(frame.documentId)) this.subscribe(tab, frame);
        }
    }

    private select(tab: Tabs.Tab) {
        const entries = Array.from(this.subscriptions.entries()).filter(([, field]) => !!field);
        const focused = entries.filter(([, field]) => field?.focused);
        const candidates = focused.length ? focused : entries;
        const [port, field] = candidates.length === 1 ? candidates[0] : [];
        if (this.selected === field?.token) return;
        this.connection = port;
        this.selected = field?.token;
        this.onField(tab, field);
    }
    private generation = 0;
    private tabId?: number;
    private windowId?: number;
    private closed = false;

    constructor(
        private unlockId: string,
        private onTab: (tab: Tabs.Tab, destination?: SidebarNavigation) => void,
        private onField: (tab?: Tabs.Tab, field?: FieldFocus) => void,
        private onPageFocus: (token: string, focused: boolean) => void
    ) {}

    async start() {
        this.windowId = (await browser.windows.getCurrent()).id;
        if (this.closed || this.windowId === undefined) return;
        this.navigation?.onCompleted.addListener(this.frameLoaded);
        browser.tabs.onActivated.addListener(this.activated);
        browser.tabs.onUpdated.addListener(this.updated);
        await this.refresh();
    }

    private activated = (info: { windowId: number }) => {
        if (info.windowId === this.windowId) void this.refresh();
    };

    private updated = (id: number, info: { url?: string; status?: string }) => {
        if (id !== this.tabId) return;
        if (info.status === "loading") this.clear();
        else if (info.url || info.status === "complete") void this.refresh();
    };

    highlight(token: string, role?: LoginAction) {
        try {
            this.connection?.postMessage({ token, role });
        } catch {
            // The original document may already be gone.
        }
    }

    private clear() {
        this.generation++;
        this.tab = undefined;
        this.selected = undefined;
        for (const port of this.subscriptions.keys()) port.disconnect();
        this.subscriptions.clear();
        this.documents.clear();
        this.connection = undefined;
        this.onField();
    }

    async refresh() {
        if (this.closed || this.windowId === undefined) return;
        this.clear();
        const generation = this.generation;
        const [tab] = await browser.tabs.query({ windowId: this.windowId, active: true });
        if (generation !== this.generation || tab?.id === undefined) return;
        this.tabId = tab.id;
        this.onTab(tab);
        if (!tab.url || !pickerOrigin(tab.url)) return;
        this.tab = tab;
        this.subscribe(tab);
        await this.subscribeChildren(tab);
    }

    private subscribe(tab: Tabs.Tab, frame?: LoginFrame) {
        const port = browser.tabs.connect(tab.id!, {
            ...(frame ? documentTarget(frame) : { frameId: 0 }),
            name: fieldPort,
        });
        this.subscriptions.set(port, undefined);
        if (frame) this.documents.add(frame.documentId);
        port.onMessage.addListener((field) => {
            if (!this.subscriptions.has(port)) return;
            if (field && typeof field === "object" && "type" in field && isSidebarDestination(field.type)) {
                const destination = field.type;
                if (typeof destination === "string") this.onTab(tab, destination);
                else {
                    void browser.runtime
                        .sendMessage({
                            type: "resolveInlineItem",
                            tabId: tab.id,
                            token: destination.itemToken,
                            unlockId: this.unlockId,
                        })
                        .then((itemId) => {
                            if (this.subscriptions.has(port) && typeof itemId === "string" && itemId)
                                this.onTab(tab, { itemId });
                        })
                        .catch(() => {});
                }
                return;
            }
            if (
                field &&
                typeof field === "object" &&
                "token" in field &&
                typeof field.token === "string" &&
                "pageFocused" in field &&
                typeof field.pageFocused === "boolean"
            )
                this.onPageFocus(field.token, field.pageFocused);
            else {
                this.subscriptions.set(port, isFieldFocus(field) ? { ...field, frame } : undefined);
                this.select(tab);
            }
        });
        port.onDisconnect.addListener(() => {
            // Pages opened before installation won't have a content script.
            void browser.runtime.lastError;
            if (!this.subscriptions.delete(port)) return;
            if (frame) this.documents.delete(frame.documentId);
            this.select(tab);
        });
    }

    stop() {
        this.closed = true;
        this.navigation?.onCompleted.removeListener(this.frameLoaded);
        browser.tabs.onActivated.removeListener(this.activated);
        browser.tabs.onUpdated.removeListener(this.updated);
        this.clear();
    }
}
