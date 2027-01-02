import type browser from "webextension-polyfill";

export interface SidebarApi {
    open(windowId: number): Promise<void>;
    ensureClosed?(windowId: number): Promise<void>;
    closeOnClick?(): Promise<void>;
    configureToolbar(enabled: boolean): Promise<void>;
    readonly canOpenFromPage: boolean;
}

type PanelWindow = { windowId: number };

// The polyfill only provides types for Firefox's sidebarAction.
interface ChromiumPanel {
    open(options: PanelWindow): Promise<void>;
    close?(options: PanelWindow): Promise<void>;
    onClosed?: {
        addListener(listener: (info: PanelWindow) => void): void;
        removeListener(listener: (info: PanelWindow) => void): void;
    };
    setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
}

const chromium = (globalThis as typeof globalThis & { chrome?: { sidePanel?: ChromiumPanel } }).chrome;

export function createSidebarApi(
    api: typeof browser,
    target = process.env.PL_EXTENSION_BROWSER,
    panel: ChromiumPanel | undefined = chromium?.sidePanel
): SidebarApi | undefined {
    if (target === "chromium" && panel?.open) {
        return {
            open: (windowId) => panel.open({ windowId }),
            ensureClosed: panel.close ? (windowId) => closePanel(panel, windowId) : undefined,
            // Keep the native popup registered for explicit WebAuthn approvals.
            configureToolbar: (enabled) => panel.setPanelBehavior({ openPanelOnActionClick: enabled }),
            canOpenFromPage: true,
        };
    }
    if (target === "firefox" && api.sidebarAction?.open) {
        return {
            open: () => api.sidebarAction.open(),
            closeOnClick: () => api.sidebarAction.close(),
            ensureClosed: async (windowId) => {
                if (await api.sidebarAction.isOpen({ windowId })) throw new Error("Sidebar still open");
            },
            // Firefox only dispatches action.onClicked when no popup is registered.
            configureToolbar: (enabled) => api.action.setPopup({ popup: enabled ? "" : "popup.html" }),
            canOpenFromPage: false,
        };
    }
}

// Install synchronously on worker startup so Firefox retains the toolbar gesture.
export function listenForSidebarClicks(api: typeof browser, reportError: () => void) {
    if (process.env.PL_EXTENSION_BROWSER === "firefox" && api.sidebarAction?.toggle) {
        api.action.onClicked.addListener(() => {
            void api.sidebarAction.toggle().catch(reportError);
        });
    }
}

export function createPopupSwitcher(api: typeof browser, sidebar: SidebarApi) {
    // Older Firefox requires a gesture to open a popup too. Leave the sidebar
    // intact if the worker cannot finish the switch on its own.
    let viaWorker = !!sidebar.ensureClosed && !sidebar.closeOnClick;
    if (sidebar.closeOnClick) {
        void api.runtime.getBrowserInfo().then(
            ({ version }) => {
                viaWorker = parseInt(version, 10) >= 149;
            },
            () => {}
        );
    }
    return async (windowId: number, saved: Promise<unknown>) => {
        if (!viaWorker) {
            await saved;
            if (sidebar.closeOnClick) await sidebar.configureToolbar(false);
            await api.action.openPopup({ windowId });
            return;
        }
        // Firefox must close during the click. Queue the handoff first because
        // closing destroys this document. Chrome closes from the worker.
        if (!sidebar.closeOnClick) await saved;
        const [opened] = await Promise.all([
            api.runtime.sendMessage({ type: "switchToPopup", windowId }),
            sidebar.closeOnClick?.(),
            saved,
        ]);
        if (!opened) throw new Error("Could not open toolbar popup");
    };
}

// Firefox's sidebar toolbar action has no default popup. Override just
// this window while opening a fallback or finishing biometric unlock.
export async function openToolbarPopup(api: typeof browser, windowId: number) {
    if (process.env.PL_EXTENSION_BROWSER !== "firefox" || !api.sidebarAction?.open)
        return api.action.openPopup({ windowId });
    await api.action.setPopup({ windowId, popup: "popup.html" });
    try {
        await api.action.openPopup({ windowId });
    } finally {
        await api.action.setPopup({ windowId, popup: null });
    }
}

// On Firefox each tab must resume inheriting the toolbar preference after approval.
export function restoreTabPopup(api: typeof browser, tabId: number) {
    return api.action.setPopup({ tabId, popup: process.env.PL_EXTENSION_BROWSER === "firefox" ? null : "popup.html" });
}

// The close request can resolve while Chrome is still animating the panel.
// Wait for this window's close notification when available (Chrome 142+).
async function closePanel(panel: ChromiumPanel, windowId: number) {
    if (!panel.close) throw new Error("Cannot close sidebar");
    const { onClosed } = panel;
    if (!onClosed) return panel.close({ windowId });
    let done: () => void;
    const closed = new Promise<void>((resolve) => (done = resolve));
    const listener = (info: PanelWindow) => {
        if (info.windowId === windowId) done();
    };
    onClosed.addListener(listener);
    // Closing an already closed panel is a no-op with no event.
    const timeout = setTimeout(() => done(), 1000);
    try {
        await panel.close({ windowId });
        await closed;
    } finally {
        clearTimeout(timeout);
        onClosed.removeListener(listener);
    }
}
