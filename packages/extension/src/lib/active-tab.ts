// Each popup or sidebar keeps its own origin in memory, outside persisted app state.
export let activeTabOrigin: string | undefined;

export function setActiveTab(url?: string) {
    activeTabOrigin = undefined;
    if (!url || !/^https?:/.test(url)) return;
    try {
        activeTabOrigin = new URL(url).origin;
    } catch {
        // An invalid destination must not leave the previous tab selected.
    }
}
