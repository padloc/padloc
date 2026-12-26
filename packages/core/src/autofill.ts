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
