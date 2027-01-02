import browser from "webextension-polyfill";
import {
    CeremonyResult,
    activatedCeremonyPort,
    ceremonyPort,
    extensionChannel,
    isPasskeyRequest,
    pageChannel,
} from "../../lib/passkeys/protocol";

const ports = new Map<string, ReturnType<typeof browser.runtime.connect>>();

// Keep the gesture in the isolated world. A site can send its own pageChannel
// messages, so never accept an activation flag from the request itself.
let buttonClickUntil = 0;
window.addEventListener(
    "click",
    (event) => {
        if (!event.isTrusted) return;
        const button = event
            .composedPath()
            .some(
                (el) =>
                    el instanceof Element &&
                    el.matches('button, input[type="button"], input[type="submit"], [role="button"]')
            );
        buttonClickUntil = button && event.button === 0 ? performance.now() + 2000 : 0;
    },
    true
);
window.addEventListener("blur", () => (buttonClickUntil = 0));

window.addEventListener(
    "pagehide",
    () => {
        buttonClickUntil = 0;
        for (const port of ports.values()) port.disconnect();
        ports.clear();
    },
    { capture: true }
);

window.addEventListener("message", (event) => {
    const data = event.data;
    if (
        event.source !== window ||
        event.origin !== location.origin ||
        data?.channel !== pageChannel ||
        typeof data.id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(data.id)
    ) {
        return;
    }
    const id = data.id as string;
    if (data.type === "cancel") {
        ports.get(id)?.disconnect();
        ports.delete(id);
        return;
    }
    if (data.type !== "request" || !isPasskeyRequest(data.request) || ports.has(id)) return;

    const reply = (result: CeremonyResult) =>
        window.postMessage({ channel: extensionChannel, id, result }, location.origin);

    // A page can initiate at most one Padloc prompt at a time.
    if (ports.size) {
        reply({ status: "native" });
        return;
    }

    try {
        const activated =
            data.request.operation === "get" &&
            performance.now() < buttonClickUntil &&
            navigator.userActivation?.isActive &&
            document.hasFocus() &&
            !document.hidden;
        buttonClickUntil = 0;
        const port = browser.runtime.connect({ name: activated ? activatedCeremonyPort : ceremonyPort });
        ports.set(id, port);
        port.onMessage.addListener((result) => {
            if (!ports.delete(id)) return;
            reply(result as CeremonyResult);
            port.disconnect();
        });
        port.onDisconnect.addListener(() => {
            if (ports.delete(id)) reply({ status: "native" });
        });
        port.postMessage(data.request);
    } catch {
        ports.delete(id);
        reply({ status: "native" });
    }
});
