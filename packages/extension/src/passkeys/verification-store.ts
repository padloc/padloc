import type { Storage } from "webextension-polyfill";
import type { PasskeyVerificationMode } from "@padloc/core/src/platform";
import type { Account } from "@padloc/core/src/account";
import type { PlatformCredential } from "@padloc/core/src/auth";
import { SimpleContainer } from "@padloc/core/src/container";
import { bytesToString, stringToBytes } from "@padloc/core/src/encoding";

export type Device = PlatformCredential | "safari";
export const verificationRp = () =>
    process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID || new URL(process.env.PL_SERVER_URL!).hostname;

// Explicit settings always win over an enrollment imported during a concurrent sync.
export class VerificationStore {
    constructor(private area: Pick<Storage.StorageArea, "get" | "set" | "remove">) {}

    key(account: Pick<Account, "id">, imported: boolean) {
        return (imported ? "pl_passkeyImport_" : "pl_passkeyVerification_") + account.id;
    }

    async mode(account: Account, extensionOrigin: string, enrolled = false): Promise<PasskeyVerificationMode> {
        const value = await this.read(account, extensionOrigin, enrolled).catch(() => null);
        return value === "session" ? "session" : value ? "biometric" : "password";
    }

    async read(account: Account, extensionOrigin: string, safariEnrolled = false): Promise<Device | "session" | null> {
        const manual = this.key(account, false);
        const imported = this.key(account, true);
        const records = await this.area.get([manual, imported]);
        const key = manual in records ? manual : imported;
        if (!account.masterKey) return null;
        if (!(key in records)) return safariEnrolled && process.env.PL_EXTENSION_BROWSER === "safari" ? "safari" : null;
        const container = new SimpleContainer().fromRaw(records[key]);
        await container.unlock(account.masterKey);
        const data = JSON.parse(bytesToString(await container.getData()));
        if (data.key !== key) return null;
        if (key === manual && data.mode === "session") return "session";
        if (process.env.PL_EXTENSION_BROWSER === "safari") return data.device === "safari" ? "safari" : null;
        return data.device &&
            (data.device.rpId === verificationRp() || data.device.rpId === extensionOrigin) &&
            data.device.id &&
            data.device.publicKey
            ? data.device
            : null;
    }

    async save(account: Account, device: Device | null | "session", imported = false) {
        if (!account.masterKey) throw new Error();
        const key = this.key(account, imported);
        const container = new SimpleContainer();
        await container.unlock(account.masterKey);
        await container.setData(
            stringToBytes(JSON.stringify(device === "session" ? { key, mode: "session" } : { key, device }))
        );
        if (!account.locked) await this.area.set({ [key]: container.toRaw() });
    }

    async reuse(account: Account, credential?: PlatformCredential) {
        if (process.env.PL_EXTENSION_BROWSER === "safari") return;
        const key = this.key(account, true);
        const saved = (await this.area.get(key))[key];
        if (!credential || credential.rpId !== verificationRp()) {
            if (saved) await this.area.remove(key);
            return;
        }
        if (saved && account.masterKey) {
            try {
                const container = new SimpleContainer().fromRaw(saved);
                await container.unlock(account.masterKey);
                const data = JSON.parse(bytesToString(await container.getData()));
                if (
                    data.key === key &&
                    data.device?.id === credential.id &&
                    data.device.publicKey === credential.publicKey &&
                    data.device.rpId === credential.rpId
                )
                    return;
            } catch {
                // A password change can invalidate the local encrypted copy.
            }
        }
        await this.save(account, credential, true);
    }
}
