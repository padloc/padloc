import { FieldType } from "@padloc/core/src/item";
import { ImportedItem } from "./fields";

export const KASPERSKY = { value: "kaspersky", label: "Kaspersky Password Manager (TXT)" };

export function importKaspersky(text: string) {
    const entries = text.replace(/\r\n?/g, "\n").split(/^---[ \t]*$/m);
    const items = [];
    for (const entry of entries) {
        const lines = entry
            .replace(/^(?:(?:Websites|Applications|Notes)?\n)+/, "")
            .replace(/\n+$/, "")
            .split("\n");
        if (!lines[0]) continue;
        const item = new ImportedItem();
        for (const [index, line] of lines.entries()) {
            const match = line.match(/^([^:]+): ?(.*)$/);
            if (!match) continue;
            const [, label, value] = match;
            if (["Website name", "Application", "Name"].includes(label)) item.name = value;
            else if (label === "Text" || label === "Comment") {
                item.column("notes", [value, ...lines.slice(index + 1)].join("\n"));
                break;
            } else if (label === "Login name") item.add(label, value, FieldType.Text);
            else item.column(label, value);
        }
        if (item.fields.length) items.push(item.build());
    }
    return Promise.all(items);
}
