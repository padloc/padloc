import browser, { Runtime, Tabs } from "webextension-polyfill";
import { html, nothing } from "lit";
import { translate as $l } from "@padloc/locale/src/translate";
import { chromiumSidePanel as chromium } from "./autofill/side-panel";
import type { LoginAction } from "@padloc/core/src/autofill";
import { fieldPort, FieldFocus, isFieldFocus, sidebarPath } from "./autofill/protocol";

export const isSidebar = location.pathname === "/" + sidebarPath;
let windowId: number | undefined;
if (!isSidebar && chromium) {
    // Capture this window before the click. Awaiting a query inside the
    // click handler can consume Chrome's user gesture.
    void browser.windows.getCurrent().then((win) => {
        windowId = win.id;
    });
}

export function sidebarButton() {
    if (
        isSidebar ||
        location.search ||
        process.env.PL_EXTENSION_BROWSER === "safari" ||
        (!chromium && !browser.sidebarAction?.open)
    )
        return nothing;
    const open = async (e: MouseEvent) => {
        if (!e.isTrusted) return;
        const button = e.currentTarget as HTMLButtonElement;
        try {
            if (chromium) {
                if (windowId === undefined) return;
                await chromium.open({ windowId });
            } else await browser.sidebarAction.open();
            window.close();
        } catch {
            // Keep the popup usable if sidebar access is disabled.
            button.textContent = $l("Retry");
            button.focus();
        }
    };
    return html`<button type="button" title=${$l("Open in sidebar")} aria-label=${$l("Open in sidebar")} @click=${open}>
        <svg
            width="1.35em"
            height="1.35em"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
        >
            <rect x="1.5" y="3" width="17" height="14" rx="3" />
            <path d="M12.5 3v14" />
        </svg>
    </button>`;
}

// One subscription per sidebar window. Switching tabs or navigating drops
// the previous field immediately, even when both pages have the same URL.
export class Sidebar {
    private connection?: Runtime.Port;
    private generation = 0;
    private tabId?: number;
    private windowId?: number;
    private closed = false;

    constructor(
        private onTab: (tab: Tabs.Tab, showSuggestions?: boolean) => void,
        private onField: (tab?: Tabs.Tab, field?: FieldFocus) => void,
        private onPageFocus: (token: string, focused: boolean) => void
    ) {}

    async start() {
        this.windowId = (await browser.windows.getCurrent()).id;
        if (this.closed || this.windowId === undefined) return;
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
        this.connection?.disconnect();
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
        if (!tab.url?.startsWith("https://")) return;
        const port = (this.connection = browser.tabs.connect(tab.id, { frameId: 0, name: fieldPort }));
        port.onMessage.addListener((field) => {
            if (port !== this.connection) return;
            if (field && typeof field === "object" && "type" in field && field.type === "showSuggestions") {
                this.onTab(tab, true);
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
            else this.onField(tab, isFieldFocus(field) ? field : undefined);
        });
        port.onDisconnect.addListener(() => {
            // Pages opened before installation won't have a content script.
            void browser.runtime.lastError;
            if (port === this.connection) this.clear();
        });
    }

    stop() {
        this.closed = true;
        browser.tabs.onActivated.removeListener(this.activated);
        browser.tabs.onUpdated.removeListener(this.updated);
        this.clear();
    }
}
