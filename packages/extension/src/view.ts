import type browser from "webextension-polyfill";
import { chromiumSidePanel } from "./autofill/side-panel";

export type ExtensionView = "popup" | "sidebar";
export interface ViewRoute {
    path: string;
    params: Record<string, string>;
}
// Independent of the encrypted app snapshot. A popup can be destroyed as soon
// as the browser focuses the panel, before a queued app.save() could finish.
export const viewKey = "openPadlocIn";
// Keep the original RouterState key so updates also clean up previously saved searches.
export const routeKey = "routerstate_";

export function canRestorePath(path: string) {
    return /^(items|settings|orgs|generator|report|support)(\/[^?#]*)?$/.test(path);
}

// Only the one-shot handoff between unlocked views may carry search text,
// tag names and tab context. Authentication and invite data never belong here.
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
    if (/^items(\/|$)/.test(params.next || path)) {
        for (const key of ["favorites", "attachments", "passkeys", "recent"]) {
            if (input[key] === "true") params[key] = "true";
        }
        if (typeof input.vault === "string") params.vault = input.vault;
        if (typeof input.report === "string") params.report = input.report;
    }
    return { path: path === "unlock" || canRestorePath(path) ? path : "", params };
}

export function preferredView(value: unknown, legacy: ExtensionView): ExtensionView {
    if (value === "popup" || value === "sidebar") return value;
    return process.env.PL_EXTENSION_BROWSER === "chromium" ? legacy : "popup";
}

export async function configureToolbar(api: typeof browser, view: ExtensionView) {
    if (process.env.PL_EXTENSION_BROWSER === "chromium") {
        // Keep the native popup registered for explicit WebAuthn approvals.
        await chromiumSidePanel?.setPanelBehavior({ openPanelOnActionClick: view === "sidebar" });
    } else if (process.env.PL_EXTENSION_BROWSER === "firefox" && typeof api.sidebarAction?.open === "function") {
        // Firefox dispatches action.onClicked only if there is no popup.
        await api.action.setPopup({ popup: view === "sidebar" ? "" : "popup.html" });
    }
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

export function createViewSwitcher(
    api: typeof browser,
    current: ExtensionView,
    panel: typeof chromiumSidePanel,
    closePopup: () => void
) {
    // Capture this before a click. Waiting for a query during a gesture can
    // prevent the browser from opening the panel.
    let windowId: number | undefined;
    const ready = api.windows.getCurrent().then((win) => {
        windowId = win.id;
    });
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
                    api.storage.local.set({ [viewKey]: next }),
                    route && api.runtime.sendMessage({ type: "rememberViewRoute", windowId, ...route }),
                ]);
                if (next === current) {
                    await saved;
                } else if (next === "sidebar") {
                    const opened = panel ? panel.open({ windowId }) : api.sidebarAction.open();
                    await Promise.all([saved, opened]);
                    closePopup();
                } else if (panel?.close) {
                    // Closing the sidebar destroys this document. The worker
                    // must finish the switch after Chrome restores page focus.
                    await saved;
                    if (!(await api.runtime.sendMessage({ type: "switchToPopup", windowId })))
                        throw new Error("Could not open toolbar popup");
                } else {
                    await saved;
                    if (!panel) await configureToolbar(api, "popup");
                    await api.action.openPopup({ windowId });
                    // Chrome before 141 cannot dismiss its own side panel.
                    if (!panel) await api.sidebarAction.close().catch(() => {});
                }
                this.preferred = next;
            } catch (error) {
                this.preferred = previous;
                await api.storage.local.set({ [viewKey]: previous });
                throw error;
            } finally {
                switching = false;
            }
        },
    };
}
