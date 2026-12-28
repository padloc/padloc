import { FieldType, VaultItem } from "./item";

// Related hosts remain useful in search. Only an explicit HTTPS destination
// (or a bare host interpreted as HTTPS) can authorize a credential release.
export function loginOrigin(value: string): string | undefined {
    if (!value || /[\s\\*]/.test(value)) return;
    if (!/^https:\/\//i.test(value)) {
        if (/[/?#@]/.test(value)) return;
        value = "https://" + value;
    }
    if (!/^https:\/\/[^/@?#]+(?:[/?#]|$)/i.test(value)) return;
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
    } catch {}
}

export function matchesLogin(item: VaultItem, origin: string) {
    return item.fields.some((field) => field.type === FieldType.Url && loginOrigin(field.value) === origin);
}

export type LoginAction = "login" | "password" | "username" | "totp";

// Prefer explicit usernames. Keep multiple candidates ambiguous so callers
// can offer individual fields without guessing which account to fill.
export function loginIdentifiers(item: VaultItem) {
    const names = item.fields.filter((field) => field.type === FieldType.Username && field.value);
    return names.length ? names : item.fields.filter((field) => field.type === FieldType.Email && field.value);
}

// A full login requires one unambiguous pair at the exact origin.
// Individual fields can still be selected explicitly without a pair.
export function loginPair(item: VaultItem, origin: string) {
    if (!matchesLogin(item, origin)) return;
    const identifiers = loginIdentifiers(item);
    const passwords = item.fields.filter((field) => field.type === FieldType.Password && field.value);
    if (identifiers.length !== 1 || passwords.length !== 1) return;
    return { username: identifiers[0], password: passwords[0] };
}
