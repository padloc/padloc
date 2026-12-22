import { FieldType, VaultItem } from "@padloc/core/src/item";
import { PasskeyRequest } from "./protocol";

export function matchingPasskeys(items: Iterable<VaultItem>, rpId: string, request: PasskeyRequest) {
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

// Only display metadata crosses the approval port, never the full item.
export function registrationItems(items: Iterable<VaultItem>, rpId: string, userName: string) {
    return [...items]
        .filter((item) => matchesRegistration(item, rpId, userName))
        .map((item) => ({ id: item.id, name: item.name, description: userName, icon: item.icon || "web" }))
        .sort((a, b) => a.name.localeCompare(b.name));
}
