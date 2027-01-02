import type browser from "webextension-polyfill";
import { sidebarPath } from "./autofill/protocol";
import { createPopupSwitcher, createSidebarApi, type SidebarApi } from "./sidebar-api";
import { savePreferences, type ExtensionView } from "./preferences";

export interface ViewRoute {
    path: string;
    params: Record<string, string>;
}
// Keep the original RouterState key so updates also clean up previously saved searches.
export const routeKey = "routerstate_";

export function canRestorePath(path: string) {
    return /^(items|settings|orgs|generator|report|support)(\/[^?#]*)?$/.test(path);
}

// Only the one-shot handoff between unlocked views may carry search text
// and tag names. Authentication and invite data never belong here.
export function persistentRoute(route: unknown): ViewRoute {
    if (!route || typeof route !== "object" || !("path" in route) || typeof route.path !== "string")
        return { path: "", params: {} };
    const path = route.path;
    const input =
        "params" in route && route.params && typeof route.params === "object"
            ? (route.params as Record<string, unknown>)
            : {};
    const params: Record<string, string> = {};
    if (path === "unlock" && typeof input.next === "string" && canRestorePath(input.next)) {
        params.next = input.next;
    }
    // Remember the Current Tab list, never the site. Unlock defaults to items.
    const destination = params.next || path;
    if ((destination === "items" || destination === "unlock") && input.host === "true") {
        params.host = "true";
    } else if (/^items(\/|$)/.test(destination)) {
        for (const key of ["favorites", "attachments", "passkeys", "recent"]) {
            if (input[key] === "true") params[key] = "true";
        }
        if (typeof input.vault === "string") params.vault = input.vault;
        if (typeof input.report === "string") params.report = input.report;
    }
    return { path: path === "unlock" || canRestorePath(path) ? path : "", params };
}

export function createView(
    api: typeof browser,
    page: { location: Pick<Location, "pathname" | "search">; close(): void },
    sidebar = createSidebarApi(api)
) {
    const isSidebar = page.location.pathname === "/" + sidebarPath;
    // Dedicated approval and biometric windows must stay in their original view.
    const extensionView =
        !page.location.search && sidebar
            ? createViewSwitcher(api, isSidebar ? "sidebar" : "popup", sidebar, () => page.close())
            : undefined;
    return { isSidebar, extensionView };
}

function createViewSwitcher(api: typeof browser, current: ExtensionView, sidebar: SidebarApi, closePopup: () => void) {
    // Capture this before a click. Waiting for a query during a gesture can
    // prevent the browser from opening the panel.
    let windowId: number | undefined;
    const ready = api.windows.getCurrent().then((win) => {
        windowId = win.id;
    });
    const switchToPopup = current === "sidebar" ? createPopupSwitcher(api, sidebar) : undefined;
    let switching = false;
    return {
        preferred: current,
        canSwitch: () => true,
        getRoute: (): (ViewRoute & { unlockId: string }) | undefined => undefined,
        async takeRoute(unlockId: string): Promise<ViewRoute | undefined> {
            await ready;
            if (windowId === undefined) return;
            return api.runtime.sendMessage({ type: "takeViewRoute", windowId, unlockId });
        },
        async open(next: ExtensionView) {
            if (switching || (next !== "popup" && next !== "sidebar")) return;
            if (windowId === undefined) throw new Error("Missing browser window");
            if (next !== current && !this.canSwitch()) return;
            switching = true;
            const previous = this.preferred;
            try {
                // Start persistence and the panel request within the click.
                // Focusing the panel may immediately destroy this popup.
                const route = next !== current ? this.getRoute() : undefined;
                const saved = Promise.all([
                    savePreferences(api.storage.local, { openPadlocIn: next }),
                    route && api.runtime.sendMessage({ type: "rememberViewRoute", windowId, ...route }),
                ]);
                if (next === current) {
                    await saved;
                } else if (next === "sidebar") {
                    await Promise.all([saved, sidebar.open(windowId)]);
                    closePopup();
                } else {
                    await switchToPopup!(windowId, saved);
                }
                this.preferred = next;
            } catch (error) {
                this.preferred = previous;
                await savePreferences(api.storage.local, { openPadlocIn: previous });
                throw error;
            } finally {
                switching = false;
            }
        },
    };
}
