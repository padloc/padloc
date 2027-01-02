import type { Storage } from "webextension-polyfill";
import type { AppState } from "@padloc/core/src/app";

export type ExtensionView = "popup" | "sidebar";
export type InlineMode = "always" | "focus" | "click" | "never";
export const inlinePicker =
    process.env.PL_EXTENSION_BROWSER === "chromium" && process.env.PL_EXTENSION_INLINE_PICKER === "1";

interface Preferences {
    openPadlocIn: ExtensionView;
    extensionInline: InlineMode;
    extensionAutofillFromApp: boolean;
    extensionBadge: boolean;
}

const keys = ["openPadlocIn", "extensionInline", "extensionAutofillFromApp", "extensionBadge"] as const;

export function normalizePreferences(raw: Record<string, unknown>, picker = inlinePicker): Preferences {
    const mode = raw.extensionInline;
    return {
        openPadlocIn:
            raw.openPadlocIn === "popup" || raw.openPadlocIn === "sidebar"
                ? raw.openPadlocIn
                : process.env.PL_EXTENSION_BROWSER === "chromium"
                ? "sidebar"
                : "popup",
        extensionInline:
            mode === "never" || mode === false
                ? "never"
                : mode === "click"
                ? picker
                    ? "click"
                    : "always"
                : mode === "always" && !picker
                ? "always"
                : "focus",
        extensionAutofillFromApp: raw.extensionAutofillFromApp !== false,
        extensionBadge: raw.extensionBadge !== false,
    };
}

// Independent keys keep a closing popup, a persistent sidebar and the worker
// from overwriting one another's preferences when saving an app snapshot.
type Local = Pick<Storage.StorageArea, "get" | "set">;
export function savePreferences(local: Pick<Local, "set">, change: Partial<Preferences>) {
    return local.set(change);
}

export class ExtensionPreferences {
    private raw: Record<string, unknown> = {};
    current = normalizePreferences({});

    async load(local: Local, state: Pick<AppState, "kind" | "id">) {
        const saved = await local.get([...keys]);
        if (keys.some((key) => !(key in saved))) {
            const stateKey = `${state.kind}_${state.id}`;
            const snapshot = (await local.get(stateKey))[stateKey] as
                | { settings?: Record<string, unknown> }
                | undefined;
            const legacy = snapshot?.settings || {};
            const defaults = normalizePreferences({
                ...legacy,
                openPadlocIn:
                    process.env.PL_EXTENSION_BROWSER === "chromium" ? legacy.extensionInlineAction : undefined,
            });
            const missing = Object.fromEntries(
                keys.filter((key) => !(key in saved) && !(key in this.raw)).map((key) => [key, defaults[key]])
            );
            if (Object.keys(missing).length) await local.set(missing);
            Object.assign(saved, missing);
        }
        // A storage event received while reading is newer than the snapshot.
        this.raw = { ...saved, ...this.raw };
        this.current = normalizePreferences(this.raw);
    }

    update(changes: Record<string, Storage.StorageChange>) {
        const changed = keys.filter((key) => changes[key] && changes[key].oldValue !== changes[key].newValue);
        if (!changed.length) return;
        for (const key of changed) this.raw[key] = changes[key].newValue;
        this.current = normalizePreferences(this.raw);
        return changed;
    }
}

export const preferences = new ExtensionPreferences();
