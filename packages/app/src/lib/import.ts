import { unmarshal, bytesToString } from "@padloc/core/src/encoding";
import { PBES2Container } from "@padloc/core/src/container";
import { validateLegacyContainer, parseLegacyContainer } from "@padloc/core/src/legacy";
import { VaultItem, FieldType } from "@padloc/core/src/item";
import { uuid } from "@padloc/core/src/util";
import { translate as $l } from "@padloc/locale/src/translate";
import { CSV, parseCSV, detectCSV, importCSV } from "./import/csv";
import { ImportedItem } from "./import/fields";
import { importJSON } from "./import/json";
import { importXML } from "./import/xml";
import { KASPERSKY, importKaspersky } from "./import/kaspersky";

export { CSV, csvFormats, hasCSVHeader, loadPapa, csvColumns, mapCSV, importCSV } from "./import/csv";
export type { ImportCSVColumn, CSVFormat } from "./import/csv";

export interface ImportFormat {
    value: string;
    label: string;
}

export const PADLOCK_LEGACY = { value: "padlock-legacy", label: "Padlock (v2)" };
export const PBES2 = {
    value: "padloc",
    get label() {
        return $l("Encrypted Container");
    },
};
export const ONEPUX = { value: "1pux", label: "1Password (1PUX)" };
const DASHLANE_ZIP = { value: "dashlane-zip", label: "Dashlane (ZIP)" };

export interface ImportData {
    format: ImportFormat;
    items: VaultItem[];
    rows?: string[][];
    unlock?: (password: string) => Promise<VaultItem[]>;
}
export async function importLegacyContainer(container: PBES2Container) {
    const records = unmarshal(bytesToString(await container.getData())) as any[];
    const items = records
        .filter(({ removed }) => !removed)
        .map(async ({ name = "Unnamed", fields = [], tags, category, updated }) => {
            return new VaultItem().fromRaw({
                id: await uuid(),
                name,
                fields,
                tags: tags || [category],
                updated,
                updatedBy: "",
                attachments: [],
            });
        });

    return Promise.all(items);
}

async function importContainer(container: PBES2Container) {
    const raw = unmarshal(bytesToString(await container.getData()));
    // Before v1.3.4 some exports serialized individual items as JSON strings.
    return raw.items.map((item: unknown) => new VaultItem().fromRaw(typeof item === "string" ? unmarshal(item) : item));
}

async function import1Pux(buffer: ArrayBuffer) {
    const { parse1PuxFile, parseToRowData } = await import("./1pux-parser");
    const { data } = await parse1PuxFile(buffer);
    const items = [];
    for (const account of data.accounts) {
        for (const vault of account.vaults) {
            for (const { item } of vault.items) {
                if (!item) continue;
                const row = parseToRowData(item, [account.attrs.name, vault.attrs.name]);
                if (!row) continue;
                const result = new ImportedItem(row.name);
                result.tags = row.tags;
                if (item.trashed) result.tags.push("trashed");
                result.column("username", row.username);
                result.column("password", row.password);
                result.column("url", row.url);
                for (const { url } of item.overview.urls || []) if (url !== row.url) result.column("url", url);
                result.column("notes", row.notes);
                for (const field of row.extraFields) result.add(field.name, field.value, field.type as FieldType);
                items.push(result.build());
            }
        }
    }
    return { format: ONEPUX, items: await Promise.all(items) };
}

async function importZip(buffer: ArrayBuffer): Promise<ImportData> {
    const { loadAsync } = await import("jszip");
    const zip = await loadAsync(buffer);
    const files = Object.values(zip.files).filter((file) => !file.dir && !file.name.startsWith("__MACOSX/"));
    const json = files.filter((file) => /\.json$/i.test(file.name) && !/(^|\/)attachments\//i.test(file.name));
    if (json.length === 1) {
        const result = await importJSON(
            JSON.parse(await json[0].async("string")),
            json[0].name.split("/").pop()!,
            "ZIP"
        );
        if (result.format.value === "proton" || result.format.value === "bitwarden") return result;
    }
    // Only read known Dashlane tables. Archives can contain unrelated files and attachments.
    const tables = files.filter((file) =>
        /(^|\/)(credentials|securenotes|secure_notes|payments|personalinfo|personal_info|id|ids)\.csv$/i.test(file.name)
    );
    if (!tables.length) throw new Error("Unsupported archive");
    const items: VaultItem[] = [];
    for (const table of tables) {
        const text = await table.async("string");
        if (!text.trim()) continue;
        const rows = await parseCSV(text);
        if (rows.length === 1) continue;
        const format = detectCSV(rows);
        if (format.value !== "dashlane") throw new Error("Unexpected Dashlane headers");
        items.push(...(await importCSV(rows, format)));
    }
    return { format: DASHLANE_ZIP, items };
}

export async function readImport(file: File): Promise<ImportData> {
    if (/\.1pux$/i.test(file.name)) return import1Pux(await file.arrayBuffer());
    if (/\.zip$/i.test(file.name)) return importZip(await file.arrayBuffer());

    // Windows exports may use UTF-16. Decode strictly so an incompatible
    // encoding cannot silently replace characters in a password.
    const bytes = new Uint8Array(await file.arrayBuffer());
    const encoding =
        bytes[0] === 0xff && bytes[1] === 0xfe
            ? "utf-16le"
            : bytes[0] === 0xfe && bytes[1] === 0xff
            ? "utf-16be"
            : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!text.trim() || text.includes("\0")) throw new Error("Invalid file");
    if (/^\s*(?:\{|\[)/.test(text) || /\.(json|pbes2|pls|set)$/i.test(file.name)) {
        const raw = JSON.parse(text);
        const legacy = validateLegacyContainer(raw);
        if (legacy || (raw.encryptedData && raw.keyParams && raw.encryptionParams)) {
            const container = legacy ? parseLegacyContainer(raw) : new PBES2Container().fromRaw(raw);
            return {
                format: legacy ? PADLOCK_LEGACY : PBES2,
                items: [],
                async unlock(password) {
                    await container.unlock(password);
                    return legacy ? importLegacyContainer(container) : importContainer(container);
                },
            };
        }
        return importJSON(raw, file.name);
    }
    if (/^\s*</.test(text) || /\.xml$/i.test(file.name)) return importXML(text.trimStart());
    if (/^\s*(Websites|Applications|Notes)\r?\n\r?\n/.test(text))
        return { format: KASPERSKY, items: await importKaspersky(text) };
    const rows = await parseCSV(text);
    const format = detectCSV(rows);
    return { format, rows, items: format === CSV ? [] : await importCSV(rows, format) };
}
