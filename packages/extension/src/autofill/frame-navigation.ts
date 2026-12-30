import browser, { Runtime, Tabs } from "webextension-polyfill";
import { loginOrigin } from "@padloc/core/src/credential-selection";
import { loginFrames, sameFrame, NavigationFrame } from "./frames";
import type { LoginFrame } from "./protocol";

// Chromium can keep the script context's original sender URL after pushState,
// replaceState or a hash change. Only the same active top document can use the
// new URL, and only when Chrome independently confirms the entire URL.
export async function verifyTopNavigation(
    sender: Runtime.MessageSender & { documentId?: string; documentLifecycle?: string; origin?: string },
    url: string
) {
    const { tab, documentId, origin } = sender;
    if (
        process.env.PL_EXTENSION_BROWSER !== "chromium" ||
        !browser.webNavigation?.getFrame ||
        sender.frameId !== 0 ||
        !documentId ||
        sender.documentLifecycle !== "active" ||
        tab?.id === undefined ||
        !tab.active ||
        tab.url !== url ||
        !origin ||
        !url.startsWith("https://") ||
        !sender.url?.startsWith("https://") ||
        loginOrigin(url) !== origin ||
        loginOrigin(sender.url) !== origin
    )
        return false;
    const frame = (await browser.webNavigation
        .getFrame({ tabId: tab.id, frameId: 0 })
        .catch(() => null)) as NavigationFrame | null;
    return (
        frame?.documentId === documentId &&
        frame.documentLifecycle === "active" &&
        frame.frameType === "outermost_frame" &&
        frame.parentFrameId === -1 &&
        !frame.errorOccurred &&
        frame.url === url
    );
}

export async function children(tab: Pick<Tabs.Tab, "id" | "url">) {
    if (
        process.env.PL_EXTENSION_BROWSER !== "chromium" ||
        !browser.webNavigation ||
        tab.id === undefined ||
        !tab.url?.startsWith("https://")
    )
        return [];
    const frames = await browser.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => null);
    return frames ? loginFrames(tab.url, frames as unknown as NavigationFrame[]) : [];
}

export function documentTarget(frame: Pick<LoginFrame, "frameId" | "documentId">) {
    return { frameId: frame.frameId, documentId: frame.documentId };
}

// The navigation API authenticates both documents. Link the child to its
// actual iframe element separately so the parent can check for occlusion.
export async function verifyFrame(id: number, url: string, frame: LoginFrame, token: string) {
    if (!(await children({ id, url })).some((current) => sameFrame(frame, current))) return false;
    const top = documentTarget({ frameId: 0, documentId: frame.parentDocumentId });
    const nonce = crypto.randomUUID();
    try {
        if ((await browser.tabs.sendMessage(id, { type: "watchFrame", nonce, origin: frame.origin }, top)) !== true)
            return false;
        const points = await browser.tabs.sendMessage(id, { type: "locateFrame", nonce, token }, documentTarget(frame));
        if (!Array.isArray(points) || !points.length) return false;
        return (await browser.tabs.sendMessage(id, { type: "verifyFrame", nonce, points }, top)) === true;
    } catch {
        return false;
    }
}
