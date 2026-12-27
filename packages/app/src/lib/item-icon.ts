import { FieldType, VaultItem } from "@padloc/core/src/item";

export function itemIcon(item: VaultItem, favicons: boolean, onlyHost?: string) {
    let url = item.fields.find((f) => f.type === FieldType.Url)?.value;

    if (url) {
        try {
            url = new URL(url).hostname;
        } catch (e) {}
    }

    const faviconUrl = url?.startsWith("*.") ? url.replace("*.", "") : url;
    const favicon =
        favicons && faviconUrl && (!onlyHost || onlyHost === faviconUrl)
            ? `https://icons.duckduckgo.com/ip3/${faviconUrl}.ico`
            : undefined;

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
