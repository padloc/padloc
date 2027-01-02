import { FieldType, VaultItem } from "@padloc/core/src/item";

// Saved URLs may omit the scheme. Never pass the original field value to the icon service.
export function faviconForUrl(value?: string, onlyHost?: string) {
    if (!value) return;
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : "https://" + value);
        if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
        const host = url.hostname.replace(/^\*\./, "");
        if (onlyHost && host !== onlyHost) return;
        if (
            !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(host) ||
            /\.(?:local|localhost|internal|test|onion|home\.arpa)$/.test(host)
        )
            return;
        return `https://icons.duckduckgo.com/ip3/${host}.ico`;
    } catch {
        return;
    }
}

export function itemIcon(item: VaultItem, favicons: boolean, onlyHost?: string) {
    const url = item.fields.find((f) => f.type === FieldType.Url)?.value;
    const favicon = favicons ? faviconForUrl(url, onlyHost) : undefined;

    const fieldTypes = new Set(item.fields.map((f) => f.type));

    const icon =
        item.icon ||
        (fieldTypes.has(FieldType.Url)
            ? "web"
            : fieldTypes.has(FieldType.Credit)
            ? "credit"
            : fieldTypes.has(FieldType.Username) && fieldTypes.has(FieldType.Password)
            ? "login"
            : fieldTypes.has(FieldType.Email) && fieldTypes.has(FieldType.Password)
            ? "email"
            : fieldTypes.has(FieldType.Password) || fieldTypes.has(FieldType.Pin)
            ? "lock"
            : "note");

    return { icon, favicon };
}
