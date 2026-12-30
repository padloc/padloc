import { parse } from "tldts";
import type { LoginFrame } from "./protocol";

export interface NavigationFrame {
    frameId: number;
    parentFrameId: number;
    frameType: string;
    documentId: string;
    parentDocumentId?: string;
    documentLifecycle: string;
    url: string;
    errorOccurred?: boolean;
}

function secureUrl(value: string) {
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && !url.username && !url.password && !url.hostname.endsWith(".")) return url;
    } catch {}
}

// A shared registrable domain only makes a frame eligible for a prompt.
// Treat private suffixes (e.g. github.io) as tenant boundaries.
export function loginFrames(url: string, frames: NavigationFrame[]): LoginFrame[] {
    const top = frames.find((f) => f.frameId === 0);
    const page = secureUrl(url);
    if (!page || !top?.documentId || top.url !== url || top.documentLifecycle !== "active" || top.errorOccurred)
        return [];
    const site = parse(page.hostname, { allowPrivateDomains: true });
    const result: LoginFrame[] = [];
    for (const frame of frames) {
        const { frameId, documentId, parentDocumentId } = frame;
        if (
            frameId <= 0 ||
            frame.frameType !== "sub_frame" ||
            frame.parentFrameId !== 0 ||
            !documentId ||
            parentDocumentId !== top.documentId ||
            frame.errorOccurred ||
            frame.documentLifecycle !== "active"
        )
            continue;
        const child = secureUrl(frame.url);
        if (!child) continue;
        if (child.origin !== page.origin) {
            if (
                page.port ||
                child.port ||
                !site.domain ||
                !(site.isIcann || site.isPrivate) ||
                parse(child.hostname, { allowPrivateDomains: true }).domain !== site.domain
            )
                continue;
        }
        result.push({ frameId, documentId, parentDocumentId, url: frame.url, origin: child.origin });
    }
    return result;
}

export function sameFrame(a: LoginFrame, b: LoginFrame) {
    return (
        a.frameId === b.frameId &&
        a.documentId === b.documentId &&
        a.parentDocumentId === b.parentDocumentId &&
        a.url === b.url &&
        a.origin === b.origin
    );
}

export async function permissionKey(
    account: string,
    item: { vaultId: string; itemId: string },
    page: string,
    child: string
) {
    const data = JSON.stringify([account, item.vaultId, item.itemId, page, child]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return "frameApproval:" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
