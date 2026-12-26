import type { PasskeyProvider } from "../passkeys/provider";
import browser, { Runtime } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import type { VaultItem } from "@padloc/core/src/item";
import { loginFields } from "@padloc/core/src/autofill";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { isValidUnlockState, UnlockState } from "../unlock-state";
import { FillSession, FillTransport } from "./transport";
import { Choice, isLoginEmail, Outcome, pickerPort, Values } from "./protocol";

function fieldsForStep(item: VaultItem, target: FillSession) {
    if (target.action !== "email") return loginFields(item, target.origin, target.action);
    const fields = loginFields(item, target.origin, "username");
    return isLoginEmail(fields?.username?.value) ? fields : undefined;
}

type Candidate = (Choice & { used: number }) &
    (
        | {
              action: "passkey";
              key: string;
          }
        | {
              action: FillSession["action"];
              itemId: string;
              vaultId: string;
              updated: number;
              revision: string;
          }
    );

// Shared access may have changed since the site menu was built. A cached
// shared vault alone cannot authorize release when the server is unreachable.
export async function refreshLoginVault(app: App, id: string) {
    const vault = passkeyVaults(app).find((v) => v.id === id);
    if (!vault) return false;
    if (!vault.org) return true;
    const refreshed = await app.syncVault({ id });
    return !!refreshed && !refreshed.error;
}

export class LoginPicker {
    constructor(
        private app: App,
        private transport: FillTransport,
        private passkeys: PasskeyProvider,
        private run: <T>(fn: () => Promise<T>) => Promise<T>,
        private restore: () => Promise<UnlockState | null>
    ) {}

    connect(port: Runtime.Port) {
        if (port.name !== pickerPort) return;
        if (
            port.sender?.id !== browser.runtime.id ||
            port.sender.tab ||
            port.sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html")
        ) {
            port.disconnect();
            return;
        }
        let closed = false;
        let session: FillSession | undefined;
        const close = () => {
            closed = true;
            session?.close();
        };
        port.onDisconnect.addListener(close);
        const start = (data: any) => {
            port.onMessage.removeListener(start);
            void this.run(async () => {
                const unlock = await this.restore();
                if (!unlock || unlock.unlockId !== data?.unlockId || closed) return;
                const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
                if (!tab || tab.id !== data.tabId || tab.url !== data.url) return;
                session = await this.transport.prepare(tab);
                if (!session || closed) return;
                const target = session;
                const unlockId = unlock.unlockId;
                const candidates = this.candidates(target);
                if (!candidates.length) {
                    // The launcher is independent of vault matches. Give it an empty
                    // state without leaving a live document session behind.
                    target.close();
                    if (!this.app.settings.extensionInline) return;
                    port.postMessage({ origin: target.origin, action: target.action, inline: true, choices: [] });
                    return true;
                }
                const choose = (id: unknown) => {
                    port.onMessage.removeListener(choose);
                    const selected = candidates.find((c) => c.id === id);
                    void this.run(async () =>
                        selected && !closed ? this.fill(target, unlockId, selected, port) : "changed"
                    )
                        .catch(() => "changed")
                        .then((result) => {
                            if (!closed) port.postMessage({ result });
                        })
                        .finally(close);
                };
                port.onMessage.addListener(choose);
                port.postMessage({
                    origin: target.origin,
                    inline: this.app.settings.extensionInline,
                    action: target.action,
                    choices: candidates.map(({ id, name, description, action }) => ({ id, name, description, action })),
                });
                return true;
            })
                .catch(() => false)
                .then((shown) => {
                    if (!shown) {
                        close();
                        port.disconnect();
                    }
                });
        };
        port.onMessage.addListener(start);
    }

    private candidates(target: FillSession) {
        const choices: Candidate[] = [];
        for (const vault of passkeyVaults(this.app)) {
            for (const item of vault.items) {
                const fields = fieldsForStep(item, target);
                if (!fields) continue;
                choices.push({
                    id: crypto.randomUUID(),
                    itemId: item.id,
                    vaultId: vault.id,
                    updated: item.updated.getTime(),
                    revision: vault.revision,
                    name: fields.username?.value || item.name,
                    description: fields.username ? [item.name, vault.label].join(" · ") : vault.label,
                    action: fields.action,
                    used: this.app.account?.itemLastUsed.get(item.id)?.getTime() || 0,
                });
            }
        }
        if (target.request) {
            for (const choice of this.passkeys.conditionalChoices(target.origin, target.request)) {
                choices.push({ ...choice, action: "passkey", id: crypto.randomUUID() });
            }
        }
        return choices.sort(
            (a, b) =>
                Number(b.action === "passkey") - Number(a.action === "passkey") ||
                b.used - a.used ||
                a.name.localeCompare(b.name)
        );
    }

    private async fill(target: FillSession, unlockId: string, ref: Candidate, picker: Runtime.Port): Promise<Outcome> {
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (ref.action === "passkey") {
            if (!target.request) return "changed";
            const result = await this.passkeys.approveConditional(
                target.origin,
                target.request,
                ref.key,
                unlockId,
                () => target.active
            );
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
        }
        if (!target.active || !(await refreshLoginVault(this.app, ref.vaultId))) return "changed";
        const lookup = () =>
            passkeyVaults(this.app)
                .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                ?.items.get(ref.itemId);
        const item = lookup();
        if (!item || item.updated.getTime() !== ref.updated) return "changed";
        const fields = fieldsForStep(item, target);
        if (!fields || fields.action !== ref.action || (fields.username?.value || item.name) !== ref.name)
            return "changed";
        const values: Values = {};
        if (ref.action === "totp" && fields.totp) values.totp = await fields.totp.transform();
        if ((ref.action === "login" || ref.action === "username") && fields.username)
            values.username = fields.username.value;
        if ((ref.action === "login" || ref.action === "password") && fields.password)
            values.password = fields.password.value;
        const outcome = await target.deliver(
            { values, passwordOnly: target.action === "login" && ref.action === "password" },
            unlock.expiresAt,
            () => lookup() === item && isValidUnlockState(unlock, this.app.account?.id),
            picker
        );
        if (outcome === "filled") await this.app.updateLastUsed(item).catch(() => {});
        return outcome;
    }
}
