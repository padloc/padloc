import browser, { Runtime } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import { loginFields } from "@padloc/core/src/autofill";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { isValidUnlockState, UnlockState } from "../unlock-state";
import { FillSession, FillTransport } from "./transport";
import { Choice, Outcome, pickerPort, Values } from "./protocol";

interface Candidate extends Choice {
    itemId: string;
    vaultId: string;
    updated: number;
    revision: string;
    used: number;
}

export class LoginPicker {
    constructor(
        private app: App,
        private transport: FillTransport,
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
                if (!candidates.length) return;
                const choose = (id: unknown) => {
                    port.onMessage.removeListener(choose);
                    const selected = candidates.find((c) => c.id === id);
                    void this.run(async () => (selected && !closed ? this.fill(target, unlockId, selected) : "changed"))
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
                const fields = loginFields(item, target.origin, target.action);
                if (!fields) continue;
                choices.push({
                    id: crypto.randomUUID(),
                    itemId: item.id,
                    vaultId: vault.id,
                    updated: item.updated.getTime(),
                    revision: vault.revision,
                    name: fields.username?.value || item.name,
                    description: [item.name, vault.label].join(" · "),
                    action: target.action,
                    used: this.app.account?.itemLastUsed.get(item.id)?.getTime() || 0,
                });
            }
        }
        return choices.sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));
    }

    private async fill(target: FillSession, unlockId: string, ref: Candidate): Promise<Outcome> {
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        const lookup = () =>
            passkeyVaults(this.app)
                .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                ?.items.get(ref.itemId);
        const item = lookup();
        if (!item || item.updated.getTime() !== ref.updated) return "changed";
        const fields = loginFields(item, target.origin, ref.action);
        if (!fields || (fields.username?.value || item.name) !== ref.name) return "changed";
        const values: Values = {};
        if (ref.action === "totp" && fields.totp) values.totp = await fields.totp.transform();
        if ((ref.action === "login" || ref.action === "username") && fields.username)
            values.username = fields.username.value;
        if ((ref.action === "login" || ref.action === "password") && fields.password)
            values.password = fields.password.value;
        const outcome = await target.deliver(
            values,
            unlock.expiresAt,
            () => lookup() === item && isValidUnlockState(unlock, this.app.account?.id)
        );
        if (outcome === "filled") await this.app.updateLastUsed(item);
        return outcome;
    }
}
