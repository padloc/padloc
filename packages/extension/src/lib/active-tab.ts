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

// Never fetch a page-controlled URL or disclose unmatched hosts to an icon
// service. Firefox can supply a raster data URL, Chromium has a local cache.
export function tabIcon(origin: string, icon?: string, cache?: string) {
    if (cache) {
        const url = new URL(cache);
        url.searchParams.set("pageUrl", origin + "/");
        url.searchParams.set("size", "32");
        return url.href;
    }
    if (
        icon &&
        icon.length <= 256 * 1024 &&
        /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/]+=*$/i.test(icon)
    )
        return icon;
}
