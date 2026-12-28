import browser, { Tabs } from "webextension-polyfill";
import { loginFrames, sameFrame, NavigationFrame } from "./frames";
import type { LoginFrame } from "./protocol";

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
