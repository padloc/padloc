export const chromiumSidePanel = (
    globalThis as typeof globalThis & {
        chrome?: { sidePanel?: { open(options: { windowId: number }): Promise<void> } };
    }
).chrome?.sidePanel;
