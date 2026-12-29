import type { Field, VaultItem } from "@padloc/core/src/item";
import type { ActiveTabActions, ItemActions } from "../elements/items-list";

// The detail view edits copies. Only associate them with the worker's exact
// saved fields while the read-only view still displays that revision.
export function detailActions(
    actions: ActiveTabActions | undefined,
    item: VaultItem,
    displayed: { id: string; updated: number } | undefined,
    fields: readonly Field[]
): ItemActions | undefined {
    const row = actions?.rows.get(item);
    if (
        !row ||
        displayed?.id !== item.id ||
        displayed.updated !== item.updated.getTime() ||
        fields.length !== item.fields.length
    )
        return;
    const result: ItemActions = { ...row, fields: new Map() };
    for (const [index, field] of fields.entries()) {
        const saved = item.fields[index];
        if (saved.name !== field.name || saved.type !== field.type || saved.value !== field.value) return;
        const action = row.fields.get(saved);
        if (action) result.fields.set(field, action);
        if (row.focusedField === saved) result.focusedField = field;
        if (row.suggested === saved) result.suggested = field;
    }
    return result;
}
