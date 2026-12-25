import { translate as $l } from "@padloc/locale/src/translate";
import { Field, FieldType, VaultItem } from "../item";
import type { App } from "../app";
import type { Passkey } from "../passkey";

type CredentialFilter =
    | { operation: "create"; excludeCredentials: readonly string[] }
    | { operation: "get"; allowCredentials: readonly string[] };

export function matchingPasskeys(items: Iterable<VaultItem>, rpId: string, request: CredentialFilter) {
    const ids = request.operation === "create" ? request.excludeCredentials : request.allowCredentials;
    return [...items].flatMap((item) =>
        item.passkeys
            .filter(
                (key) =>
                    key.rpId === rpId &&
                    ((request.operation === "get" && !ids.length) || ids.includes(key.credentialId))
            )
            .map((passkey) => ({ item, passkey }))
    );
}

export function matchesRegistration(item: VaultItem, rpId: string, userName: string) {
    return (
        item.fields.some((field) => field.type === FieldType.Username && field.value === userName) &&
        item.fields.some((field) => {
            if (field.type !== FieldType.Url) return false;
            try {
                const url = new URL(field.value.includes("://") ? field.value : "https://" + field.value);
                return (url.protocol === "https:" || url.protocol === "http:") && url.hostname === rpId;
            } catch {
                return false;
            }
        })
    );
}

// Return only display metadata to the account picker.
export function registrationItems(items: Iterable<VaultItem>, rpId: string, userName: string) {
    return [...items]
        .filter((item) => matchesRegistration(item, rpId, userName))
        .map((item) => ({ id: item.id, name: item.name, description: userName, icon: item.icon || "web" }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

export function passkeyVaults(app: App, write = false) {
    const account = app.account;
    if (!account || account.locked) return [];
    return app.vaults
        .filter((vault) => {
            if (vault.error) return false;
            if (vault.org) {
                const org = app.getOrg(vault.org.id);
                if (!org?.canRead(vault, account) || org.isSuspended(account)) return false;
            } else if (vault.id !== account.mainVault.id) return false;
            return !write || app.isEditable(vault);
        })
        .sort((a, b) => Number(!!a.org) - Number(!!b.org));
}

/** Resolve permissions again at approval time and confirm sync before reporting success. */
export async function savePasskey(
    app: App,
    passkey: Passkey,
    target: { vaultId: string; itemId: string } | { vaultId: string; name: string; origin: string }
) {
    const vault = passkeyVaults(app, true).find(({ id }) => id === target.vaultId);
    if (!vault || !app.authInfo?.supportsPasskeys) throw new Error("Cannot register a passkey in this vault");
    const destination = "itemId" in target;
    const id = destination ? target.itemId : crypto.randomUUID();
    const { requiresPasskeySupport } = vault;

    if (destination) {
        const item = vault.items.get(id);
        if (
            !item ||
            !matchesRegistration(item, passkey.rpId, passkey.userName) ||
            !vault.items.addPasskey(id, passkey)
        ) {
            throw new Error("Cannot add passkey to the selected item");
        }
    } else {
        vault.items.update(
            new VaultItem({
                id,
                name: target.name,
                icon: "passkey",
                fields: [
                    new Field({ type: FieldType.Username, name: $l("Username"), value: passkey.userName }),
                    new Field({ type: FieldType.Url, name: $l("Website"), value: target.origin }),
                ],
                passkeys: [passkey],
                updatedBy: app.account!.id,
            })
        );
    }
    try {
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const current = app.getVault(vault.id);
        const saved = current?.items.get(id);
        if (!current || current.error || !saved || !current.items.isPasskeySynced(id, passkey.credentialId))
            throw new Error("Passkey sync was not confirmed");
        return { id, name: saved.name, icon: saved.icon || "web" };
    } catch (error) {
        const current = app.getVault(vault.id);
        const item = current?.items.get(id);
        if (current && item) {
            if (destination) {
                // Undo only this registration, keeping other pending edits intact.
                item.passkeys = item.passkeys.filter((key) => key.credentialId !== passkey.credentialId);
            } else {
                current.items.remove(item);
            }
            current.requiresPasskeySupport = requiresPasskeySupport;
            await app.saveVault(current);
        }
        throw error;
    }
}
