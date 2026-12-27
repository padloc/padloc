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

// Candidate projection is independent of the browser DOM. Ambiguous credentials
// remain available through explicit manual field selection.
export function loginFields(item: VaultItem, origin: string, action: LoginAction) {
    if (!matchesLogin(item, origin)) return;
    const fields = (type: FieldType) => item.fields.filter((field) => field.type === type && field.value);
    const identifiers = loginIdentifiers(item);
    const passwords = fields(FieldType.Password);
    const codes = fields(FieldType.Totp);
    const username = identifiers.length === 1 ? identifiers[0] : undefined;
    const password = passwords.length === 1 ? passwords[0] : undefined;
    if (action === "totp") return codes.length === 1 ? { action, username, totp: codes[0] } : undefined;
    if (!password || identifiers.length > 1 || (!username && action === "username")) return;
    // A login without a typed identifier can only offer an explicit password fill.
    // Never infer an identifier from a label or an unrelated text field.
    const offered: LoginAction = action === "login" && !username ? "password" : action;
    return { action: offered, username, password };
}
