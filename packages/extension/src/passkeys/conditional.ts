import {
    AssertionResponse,
    extensionChannel,
    isPasskeyRequest,
    pageChannel,
    PasskeyRequest,
    relyingParty,
} from "./protocol";

interface Pending {
    id: string;
    request: Extract<PasskeyRequest, { operation: "get" }>;
}

// A conditional request is passive. Retain the public request in the isolated
// document. Do not query the vault, open a popup or report credential counts.
export function observeConditional(cancel: () => void) {
    let current: Pending | undefined;
    const clear = () => {
        if (current) cancel();
        current = undefined;
    };
    window.addEventListener("pagehide", clear, true);
    window.addEventListener("message", (event) => {
        const data = event.data;
        if (
            event.source !== window ||
            event.origin !== location.origin ||
            data?.channel !== pageChannel ||
            typeof data.id !== "string" ||
            !/^[a-f0-9-]{36}$/.test(data.id)
        )
            return;
        if (data.type === "cancel") {
            if (current?.id === data.id) clear();
            return;
        }
        if (!isPasskeyRequest(data.request)) return;
        if (data.type === "request") {
            clear();
            cancel();
            return;
        }
        if (
            data.type !== "conditional" ||
            data.request.operation !== "get" ||
            !relyingParty(location.origin, data.request.rpId)
        )
            return;
        clear();
        current = { id: data.id, request: data.request };
    });
    return {
        get pending() {
            return current;
        },
        complete(pending: Pending, credential: AssertionResponse) {
            if (current !== pending) return false;
            current = undefined;
            window.postMessage(
                { channel: extensionChannel, id: pending.id, result: { status: "success", credential } },
                location.origin
            );
            return true;
        },
    };
}
