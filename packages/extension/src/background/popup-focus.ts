import type browser from "webextension-polyfill";
import type { Runtime } from "webextension-polyfill";

export async function popupFocused(api: typeof browser, windowId: number, picker?: Runtime.Port) {
    // On macOS Chrome can give its action popup focus instead of the
    // parent window. Never treat a last-focused window alone as approval.
    if (process.env.PL_EXTENSION_BROWSER !== "chromium" || !picker) return false;
    if ((await api.windows.getLastFocused()).id !== windowId) return false;

    // Ask the same authenticated picker port that supplied the choice.
    // Manual context-menu fills have no picker and always require window focus.
    const focusToken = crypto.randomUUID();
    return new Promise<boolean>((resolve) => {
        const finish = (focused: boolean) => {
            clearTimeout(timer);
            picker.onMessage.removeListener(reply);
            picker.onDisconnect.removeListener(cancel);
            resolve(focused);
        };
        const cancel = () => finish(false);
        const reply = (message: unknown) => {
            const data = message as { focusToken?: unknown; focused?: unknown };
            finish(data?.focusToken === focusToken && data.focused === true);
        };
        const timer = setTimeout(cancel, 1000);
        picker.onDisconnect.addListener(cancel);
        picker.onMessage.addListener(reply);
        try {
            picker.postMessage({ focusToken });
        } catch {
            cancel();
        }
    });
}
