import type browser from "webextension-polyfill";

export interface SidebarApi {
    open(windowId: number): Promise<void>;
    close?(windowId: number): Promise<void>;
    configureToolbar(enabled: boolean): Promise<void>;
    readonly canOpenFromPage: boolean;
    readonly switchViaWorker: boolean;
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
            close: panel.close ? (windowId) => closePanel(panel, windowId) : undefined,
            // Keep the native popup registered for explicit WebAuthn approvals.
            configureToolbar: (enabled) => panel.setPanelBehavior({ openPanelOnActionClick: enabled }),
            canOpenFromPage: true,
            switchViaWorker: !!panel.close,
        };
    }
    if (target === "firefox" && api.sidebarAction?.open) {
        return {
            open: () => api.sidebarAction.open(),
            close: () => api.sidebarAction.close(),
            // Firefox only dispatches action.onClicked when no popup is registered.
            configureToolbar: (enabled) => api.action.setPopup({ popup: enabled ? "" : "popup.html" }),
            canOpenFromPage: false,
            switchViaWorker: false,
        };
    }
}

// Install synchronously on worker startup so Firefox retains the toolbar gesture.
export function listenForSidebarClicks(api: typeof browser, reportError: () => void) {
    if (process.env.PL_EXTENSION_BROWSER === "firefox" && api.sidebarAction?.open) {
        api.action.onClicked.addListener(() => {
            void api.sidebarAction.open().catch(reportError);
        });
    }
}

export async function switchToPopup(api: typeof browser, sidebar: SidebarApi, windowId: number) {
    if (sidebar.switchViaWorker) {
        // Closing the sidebar destroys this document. The worker must finish the switch.
        if (!(await api.runtime.sendMessage({ type: "switchToPopup", windowId })))
            throw new Error("Could not open toolbar popup");
        return;
    }
    // Firefox opens the popup first. Older Chromium versions cannot close the panel.
    if (sidebar.close) await sidebar.configureToolbar(false);
    await api.action.openPopup({ windowId });
    await sidebar.close?.(windowId).catch(() => {});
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
