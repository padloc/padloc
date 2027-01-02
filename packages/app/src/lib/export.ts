import { VaultItem } from "@padloc/core/src/item";
import { PBES2Container } from "@padloc/core/src/container";
import { marshal, stringToBytes } from "@padloc/core/src/encoding";
import { loadPapa, ImportFormat, CSV, PBES2 } from "./import";

export const supportedFormats: ImportFormat[] = [CSV, PBES2];
export { CSV, PBES2 } from "./import";

function itemsToTable(items: VaultItem[]) {
    // Array of column names
    let cols = ["name", "tags"];
    // Column indizes associated with field names. An item can have several fields with the
    // same name (e.g. two "URL" fields), so each name gets as many columns as the most
    // any single item uses: "URL", "URL 2", ...
    let colInds: Record<string, number[]> = {};
    // Two dimensional array, starting with column names
    let table = [cols];

    // Fill up columns array with field names
    for (let item of items) {
        const counts: Record<string, number> = {};
        for (let field of item.fields) {
            const n = (counts[field.name] = (counts[field.name] || 0) + 1);
            const inds = (colInds[field.name] = colInds[field.name] || []);
            if (inds.length < n) {
                inds.push(cols.length);
                cols.push(n === 1 ? field.name : `${field.name} ${n}`);
            }
        }
    }

    // Creates an array of empty strings with the length of the `cols` array
    function emptyRow() {
        var l = cols.length;
        var row: string[] = [];
        while (l--) {
            row.push("");
        }
        return row;
    }

    // Add a row for each item
    items.forEach(function (item) {
        // Create an empty row to be filled with item name, category and field values
        var row = emptyRow();
        // VaultItem name and category are always the first and second column respectively
        row[0] = item.name;
        row[1] = item.tags.join(",");

        // Fill up columns with corrensponding field values if the fields exist on the item. All
        // other columns remain empty
        const counts: Record<string, number> = {};
        item.fields.forEach(function (field) {
            const n = (counts[field.name] = (counts[field.name] || 0) + 1);
            row[colInds[field.name][n - 1]] = field.value;
        });

        // Add row to table
        table.push(row);
    });

    return table;
}

export async function asCSV(items: VaultItem[]): Promise<string> {
    const papa = await loadPapa();
    return papa.unparse(itemsToTable(items));
}

export async function asPBES2Container(items: VaultItem[], password: string): Promise<string> {
    // Attachments are left out of the export. The items are the vault's own objects,
    // so they must not be changed here.
    const rawItems = items.map((item) => ({ ...item.toRaw(), attachments: [] }));

    const container = new PBES2Container();
    await container.unlock(password);
    await container.setData(stringToBytes(marshal({ items: rawItems })));
    return container.toJSON();
}
