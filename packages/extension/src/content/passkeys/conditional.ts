import {
    AssertionResponse,
    extensionChannel,
    isPasskeyRequest,
    pageChannel,
    AssertionRequest,
    relyingParty,
} from "../../lib/passkeys/protocol";

interface Pending {
    id: string;
    request: AssertionRequest;
}

// Do not open a view or respond to the page when a conditional request arrives.
// An already connected sidebar can refresh its list for the new request.
export function observeConditional(cancel: () => void, changed: (request?: AssertionRequest) => void) {
    let current: Pending | undefined;
    const clear = () => {
        if (!current) return;
        current = undefined;
        cancel();
        changed();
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
        // Forward only the validated WebAuthn fields, never arbitrary page properties.
        const { challenge, rpId, userVerification, allowCredentials } = data.request;
        current = { id: data.id, request: { operation: "get", challenge, rpId, userVerification, allowCredentials } };
        changed(current.request);
    });
    return {
        get pending() {
            return current;
        },
        complete(pending: Pending, credential: AssertionResponse) {
            if (current !== pending) return false;
            current = undefined;
            changed();
            window.postMessage(
                { channel: extensionChannel, id: pending.id, result: { status: "success", credential } },
                location.origin
            );
            return true;
        },
    };
}
