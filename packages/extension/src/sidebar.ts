import browser, { Runtime, Tabs } from "webextension-polyfill";
import { html, nothing } from "lit";
import { translate as $l } from "@padloc/locale/src/translate";
import { fieldPort, FieldFocus, isFieldFocus, sidebarPath } from "./autofill/protocol";

export const isSidebar = location.pathname === "/" + sidebarPath;
const chromium = (
    globalThis as typeof globalThis & {
        chrome?: { sidePanel?: { open(options: { windowId: number }): Promise<void> } };
    }
).chrome?.sidePanel;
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
    return html`<button
        type="button"
        class="open-sidebar"
        @click=${open}
        style="display:flex;align-items:center;justify-content:center;gap:6px;position:relative;z-index:1;cursor:pointer;background:var(--button-background);color:inherit;border:0;border-radius:10px;font:inherit;font-weight:600;font-size:0.87em;padding:8px;margin:6px 10px 0;width:calc(100% - 20px)"
    >
        <svg
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            aria-hidden="true"
        >
            <rect x="1.5" y="3" width="17" height="14" rx="3" />
            <path d="M12.5 3v14" />
        </svg>
        ${$l("Open in sidebar")}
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
        private onTab: (tab: Tabs.Tab) => void,
        private onField: (tab?: Tabs.Tab, field?: FieldFocus) => void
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
            if (port === this.connection) this.onField(tab, isFieldFocus(field) ? field : undefined);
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
