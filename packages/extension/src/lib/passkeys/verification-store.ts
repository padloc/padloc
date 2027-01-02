import type { Storage } from "webextension-polyfill";
import type { PasskeyVerificationMode } from "./verification-protocol";
import type { Account } from "@padloc/core/src/account";
import { SimpleContainer } from "@padloc/core/src/container";
import { bytesToString, stringToBytes } from "@padloc/core/src/encoding";

export interface PlatformCredential {
    id: string;
    publicKey: string;
    rpId: string;
}

export type Device = PlatformCredential | "safari";

// Firefox needs a permitted RP domain. Chromium can use the extension origin directly.
export const verificationRp = (extensionOrigin: string) =>
    process.env.PL_EXTENSION_BROWSER === "firefox"
        ? process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID || new URL(process.env.PL_SERVER_URL!).hostname
        : extensionOrigin;

export class VerificationStore {
    constructor(private area: Pick<Storage.StorageArea, "get" | "set">) {}

    key(accountId: string) {
        return "pl_passkeyVerification_" + accountId;
    }

    async mode(account: Account, extensionOrigin: string): Promise<PasskeyVerificationMode> {
        const value = await this.read(account, extensionOrigin).catch(() => null);
        return value === "session" ? "session" : value ? "biometric" : "password";
    }

    async read(account: Account, extensionOrigin: string): Promise<Device | "session" | null> {
        const key = this.key(account.id);
        const record = (await this.area.get(key))[key];
        if (!record || !account.masterKey) return null;
        const container = new SimpleContainer().fromRaw(record);
        await container.unlock(account.masterKey);
        const data = JSON.parse(bytesToString(await container.getData()));
        if (data.key !== key) return null;
        if (data.mode === "session") return "session";
        if (process.env.PL_EXTENSION_BROWSER === "safari") return data.device === "safari" ? "safari" : null;
        const { device } = data;
        return device?.rpId === verificationRp(extensionOrigin) && device.id && device.publicKey ? device : null;
    }

    async save(account: Account, device: Device | null | "session") {
        if (!account.masterKey) throw new Error();
        const key = this.key(account.id);
        const container = new SimpleContainer();
        await container.unlock(account.masterKey);
        await container.setData(
            stringToBytes(JSON.stringify(device === "session" ? { key, mode: "session" } : { key, device }))
        );
        if (!account.locked) await this.area.set({ [key]: container.toRaw() });
    }
}
