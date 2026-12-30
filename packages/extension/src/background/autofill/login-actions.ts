import { preferences } from "../../lib/preferences";
import { refreshCredentialVault } from "../vault-access";
import type { PasskeyProvider } from "../passkeys/provider";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import { credentialVaults, preferredLoginOptions, loginOrigin } from "@padloc/core/src/credential-selection";
import { loginOptions, Option } from "../../lib/autofill/options";
import { isValidUnlockState, UnlockState } from "../unlock-state";
import { FillSession, FillTransport } from "./transport";
import { Outcome, pickerPort, type ShortcutAction, LoginFrame, ItemBinding, Values } from "../../lib/autofill/protocol";
import { permissionKey } from "../../lib/autofill/frames";

export type ChoiceResult = Outcome | (() => Promise<Outcome>);
export function finishChoice(result: ChoiceResult) {
    return typeof result === "function" ? result() : result;
}

export type Candidate = {
    id: string;
    itemId: string;
    vaultId: string;
    updated: number;
    name: string;
    used: number;
} & (
    | { action: "passkey"; key: string }
    | { action: Option["action"]; index?: number; manualText?: boolean; revision: string }
);

// Shared access may have changed since the site menu was built. A cached
// shared vault alone cannot authorize release when the server is unreachable.
export async function refreshLoginVault(app: App, id: string) {
    const vault = credentialVaults(app).find((v) => v.id === id);
    if (!vault) return false;
    return !vault.org || refreshCredentialVault(app, vault);
}

// Shared credential policy and release path. Every surface re-enters the
// worker queue for the final account, revision and target checks.
export class LoginActions {
    constructor(
        readonly app: App,
        readonly transport: FillTransport,
        private passkeys: PasskeyProvider,
        readonly run: <T>(fn: () => Promise<T>) => Promise<T>,
        readonly restore: () => Promise<UnlockState | null>
    ) {}

    private async approvalKey(origin: string, frame: LoginFrame, ref: Candidate) {
        if (!this.app.account) throw new Error("Locked");
        return permissionKey(this.app.account.id, ref, origin, frame.origin);
    }

    async approvals(origin: string, frame: LoginFrame, refs: Map<string, Candidate>) {
        const keys = await Promise.all(
            Array.from(refs.values(), async (ref) => [ref.id, await this.approvalKey(origin, frame, ref)] as const)
        );
        const stored = await browser.storage.local.get(keys.map(([, key]) => key));
        return new Set(keys.filter(([, key]) => stored[key] === true).map(([id]) => id));
    }

    // Count items before filtering by form step. An email-only page must not
    // silently select one account just because another uses a username.
    async shortcutsEnabled(origin: string) {
        if (this.app.state.locked) return (await this.app.state.index.matchHost(new URL(origin).host)) <= 1;
        let found = false;
        for (const vault of credentialVaults(this.app)) {
            for (const item of vault.items) {
                if (!loginOptions(item, origin, "login").length) continue;
                if (found) return false;
                found = true;
            }
        }
        return true;
    }

    // A keyboard gesture selects a role, never an item ID supplied by the page.
    async shortcut(tab: Tabs.Tab, token: string, action: ShortcutAction) {
        const unlock = await this.restore();
        const origin = tab.url && loginOrigin(tab.url);
        if (!origin || !(await this.shortcutsEnabled(origin))) return "changed";
        if (!unlock) return "choose";
        const target = await this.transport.prepare(tab, { shortcutToken: token });
        if (!target) return "changed";
        try {
            if (
                (target.focused !== "username" && target.focused !== "password") ||
                (action === "login" ? target.action !== "login" : action !== target.focused)
            )
                return "changed";
            const refs = this.candidates({ origin: target.origin, action: target.action, request: undefined }, false);
            const candidates = Array.from(refs.values());
            const first = candidates[0];
            if (!first) return "choose";
            if (candidates.some((ref) => ref.itemId !== first.itemId || ref.vaultId !== first.vaultId))
                return "changed";
            const item = this.app.getVault(first.vaultId)?.items.get(first.itemId);
            if (!item) return "changed";
            const choices = preferredLoginOptions(item, candidates, action);
            if (choices.length !== 1) return "choose";
            return await this.fill(target, unlock.unlockId, choices[0]);
        } finally {
            target.close();
        }
    }

    async bindings(refs: Map<string, Candidate>, origin: string, frame?: LoginFrame): Promise<ItemBinding[]> {
        const approved = frame && frame.origin !== origin ? await this.approvals(origin, frame, refs) : undefined;
        return Array.from(refs.values(), (ref) => ({
            id: ref.id,
            ...(approved && !approved.has(ref.id) ? { confirmOrigin: frame!.origin } : {}),
            itemId: ref.itemId,
            vaultId: ref.vaultId,
            updated: ref.updated,
            action: ref.action,
            ...(ref.action === "passkey" ? { passkeyName: ref.name } : { index: ref.index }),
        }));
    }

    candidates(target: Pick<FillSession, "origin" | "action" | "request">, allowText: boolean, includeFields = true) {
        const refs = new Map<string, Candidate>();
        for (const vault of includeFields ? credentialVaults(this.app) : []) {
            for (const item of vault.items) {
                for (const option of loginOptions(item, target.origin, target.action, allowText)) {
                    const id = crypto.randomUUID();
                    refs.set(id, {
                        id,
                        action: option.action,
                        index: option.index,
                        manualText: option.manualText,
                        itemId: item.id,
                        vaultId: vault.id,
                        updated: item.updated.getTime(),
                        revision: vault.revision,
                        name: option.manualText ? item.name : option.username?.value || item.name,
                        used: this.app.account?.itemLastUsed.get(item.id)?.getTime() || 0,
                    });
                }
            }
        }
        if (target.request) {
            for (const choice of this.passkeys.conditionalChoices(target.origin, target.request)) {
                const id = crypto.randomUUID();
                refs.set(id, { ...choice, action: "passkey", id });
            }
        }
        return refs;
    }

    async choose(
        target: FillSession,
        unlockId: string,
        ref: Candidate,
        source: Runtime.Port | "inline",
        approval?: string
    ): Promise<ChoiceResult> {
        if (target.frame) {
            if (ref.action === "passkey" || ref.manualText) return "changed";
            if (target.frame.origin !== target.origin) {
                const key = await this.approvalKey(target.origin, target.frame, ref);
                if (source === "inline" || !approval) {
                    if ((await browser.storage.local.get(key))[key] !== true) return "changed";
                }
                const result = await this.fill(target, unlockId, ref, source);
                if (result === "filled" && source !== "inline" && approval === "always") {
                    await browser.storage.local.set({ [key]: true });
                }
                return result;
            }
        }
        if (ref.action !== "passkey") return this.fill(target, unlockId, ref, source);
        const picker = source && source !== "inline" && source.name === pickerPort ? source : undefined;
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (!target.request || (source === "inline" && target.focused !== "username")) return "changed";
        const signal = await target.beginVerification(picker);
        if (target.request.userVerification === "required" && !signal) return "changed";
        const request = target.request;
        // Do not block lock, logout or account changes while waiting for the user.
        const sign = async () => {
            try {
                const result = await this.passkeys.approveConditional(
                    target.origin,
                    request,
                    ref.key,
                    unlockId,
                    () => target.active,
                    ref,
                    signal ? { signal, tabId: target.tabId, port: source === "inline" ? undefined : source } : undefined
                );
                const deliver = async (): Promise<Outcome> => {
                    const unlock = await this.restore();
                    if (!unlock || unlock.unlockId !== unlockId || !target.active) return "changed";
                    if (!result) return "changed";
                    const outcome = await target.deliver(
                        { assertion: result.assertion },
                        unlock.expiresAt,
                        () => isValidUnlockState(unlock, this.app.account?.id),
                        picker
                    );
                    if (outcome === "filled") {
                        await this.app.updateLastUsed(result.item, result.credentialId).catch(() => {});
                        // An account sync must not keep successful sign-in UI waiting.
                        void this.run(async () => {
                            if ((await this.restore())?.unlockId === unlockId) await this.app.syncAccount();
                        }).catch(() => {});
                    }
                    return outcome;
                };
                return await (signal ? this.run(deliver) : deliver());
            } finally {
                target.close();
            }
        };
        return signal ? sign : sign();
    }

    private async fill(
        target: FillSession,
        unlockId: string,
        ref: Candidate,
        source?: Runtime.Port | "inline"
    ): Promise<Outcome> {
        const picker = source && source !== "inline" && source.name === pickerPort ? source : undefined;
        // Inline actions and keyboard shortcuts are independent of the app preference.
        const allowed = () => !source || source === "inline" || preferences.current.extensionAutofillFromApp;
        if (!allowed()) return "changed";
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (ref.action === "passkey") return "changed";
        if (!target.active || !(await refreshLoginVault(this.app, ref.vaultId))) return "changed";
        const lookup = () =>
            credentialVaults(this.app)
                .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                ?.items.get(ref.itemId);
        const item = lookup();
        if (!item || item.updated.getTime() !== ref.updated) return "changed";
        if (ref.manualText && (!target.allowText || target.focused !== "username")) return "changed";
        const fields = loginOptions(item, target.origin, target.action, ref.manualText).find(
            (f) => f.index === ref.index && f.action === ref.action
        );
        if (
            !fields ||
            fields.action !== ref.action ||
            fields.manualText !== ref.manualText ||
            (fields.manualText ? item.name : fields.username?.value || item.name) !== ref.name
        )
            return "changed";
        const values: Values = {};
        if (ref.action === "totp" && fields.totp) values.totp = await fields.totp.transform();
        if ((ref.action === "login" || ref.action === "username") && fields.username)
            values.username = fields.username.value;
        if ((ref.action === "login" || ref.action === "password") && fields.password)
            values.password = fields.password.value;
        const outcome = await target.deliver(
            {
                values,
                manualText: ref.manualText,
                only:
                    target.action === "login" && (ref.action === "password" || ref.action === "username")
                        ? ref.action
                        : undefined,
            },
            unlock.expiresAt,
            () => allowed() && lookup() === item && isValidUnlockState(unlock, this.app.account?.id),
            picker
        );
        if (outcome === "filled") await this.app.updateLastUsed(item).catch(() => {});
        return outcome;
    }
}
