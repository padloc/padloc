import browser, { Runtime } from "webextension-polyfill";

const themeUrl = "icon-theme.html";
const query = "(prefers-color-scheme: dark)";

export function toolbarIcon(signedIn: boolean, dark: boolean) {
    const name = signedIn ? "icon" : "icon-grayscale";
    const path = name + ".png";
    const darkPath = name + "-dark.png";
    if (process.env.PL_EXTENSION_BROWSER === "safari") {
        // Safari selects the variant itself, including while the worker is asleep.
        return {
            path,
            variants: [
                { 128: darkPath, color_schemes: ["dark"] },
                { 128: path, color_schemes: ["light"] },
            ],
        };
    }
    return { path: dark ? darkPath : path };
}

// Chromium workers have no matchMedia. The offscreen document only monitors
// the system appearance and reports changes to this extension's worker.
interface ChromiumThemeAPI {
    offscreen?: { createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void> };
    runtime: { getContexts(filter: { documentUrls: string[] }): Promise<unknown[]> };
}

export async function watchIconTheme(update: (dark: boolean) => void) {
    if (process.env.PL_EXTENSION_BROWSER === "firefox" && typeof matchMedia === "function") {
        const scheme = matchMedia(query);
        scheme.addEventListener("change", () => update(scheme.matches));
        update(scheme.matches);
        return;
    }
    if (process.env.PL_EXTENSION_BROWSER !== "chromium") return;
    const api = browser as unknown as ChromiumThemeAPI;
    if (!api.offscreen) return;
    const url = browser.runtime.getURL(themeUrl);
    browser.runtime.onMessage.addListener((message: unknown, sender: Runtime.MessageSender) => {
        if (
            sender.id === browser.runtime.id &&
            sender.url === url &&
            typeof message === "object" &&
            message &&
            "type" in message &&
            message.type === "icon-theme" &&
            "dark" in message &&
            typeof message.dark === "boolean"
        )
            update(message.dark);
    });
    if ((await api.runtime.getContexts({ documentUrls: [url] })).length) {
        // Reconnect after a worker restart.
        await browser.runtime.sendMessage("read-icon-theme");
    } else {
        await api.offscreen.createDocument({
            url: themeUrl,
            reasons: ["MATCH_MEDIA"],
            justification: "Match the Padloc toolbar icon to the system appearance.",
        });
    }
}
