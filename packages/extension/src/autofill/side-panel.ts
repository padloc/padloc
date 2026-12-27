type PanelWindow = { windowId: number };
export const chromiumSidePanel = (
    globalThis as typeof globalThis & {
        chrome?: {
            sidePanel?: {
                open(options: PanelWindow): Promise<void>;
                close?(options: PanelWindow): Promise<void>;
                onClosed?: {
                    addListener(listener: (info: PanelWindow) => void): void;
                    removeListener(listener: (info: PanelWindow) => void): void;
                };
                setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
            };
        };
    }
).chrome?.sidePanel;

// The close request can resolve while Chrome is still animating the panel.
// Wait for this window's close notification when available (Chrome 142+).
export async function closePanel(windowId: number) {
    if (!chromiumSidePanel?.close) throw new Error("Cannot close sidebar");
    const { onClosed } = chromiumSidePanel;
    if (!onClosed) return chromiumSidePanel.close({ windowId });
    let done: () => void;
    const closed = new Promise<void>((resolve) => (done = resolve));
    const listener = (info: PanelWindow) => {
        if (info.windowId === windowId) done();
    };
    onClosed.addListener(listener);
    // Closing an already closed panel is a no-op with no event.
    const timeout = setTimeout(() => done(), 1000);
    try {
        await chromiumSidePanel.close({ windowId });
        await closed;
    } finally {
        clearTimeout(timeout);
        onClosed.removeListener(listener);
    }
}
