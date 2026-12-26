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

export type LoginAction = "login";

// Candidate projection is independent of the browser DOM. Ambiguous credentials
// remain available through explicit manual field selection.
export function loginFields(item: VaultItem, origin: string, action: LoginAction) {
    if (!matchesLogin(item, origin)) return;
    const fields = (type: FieldType) => item.fields.filter((field) => field.type === type && field.value);
    const names = fields(FieldType.Username);
    const identifiers = names.length ? names : fields(FieldType.Email);
    const passwords = fields(FieldType.Password);
    if (action === "login" && identifiers.length === 1 && passwords.length === 1) {
        return { username: identifiers[0], password: passwords[0] };
    }
    return;
}
