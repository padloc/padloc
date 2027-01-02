import type { Vault } from "@padloc/core/src/vault";
import type { Field, VaultItem } from "@padloc/core/src/item";

export interface ItemAction {
    id: string;
    label: string;
    run: (event: MouseEvent | KeyboardEvent, source?: "detail") => void;
    highlight?: (source?: "detail") => () => void;
}

// Use the item itself for Fill Login so only one matching row is highlighted.
export type FillTarget = Field | VaultItem | ItemAction;

export interface ItemActions {
    login?: ItemAction;
    passkeys: (ItemAction & { account: string })[];
    fields: Map<Field, ItemAction>;
    // The detail drawer follows the input even when Fill Login is the primary suggestion.
    focusedField?: Field;
    suggested?: FillTarget;
}

// Suggestions are for display. Only explicit actions on the exact item are available.
export interface ItemSuggestions {
    summary: { title: string; count: number; favicon?: string };
    items: readonly { item: VaultItem; vault: Vault }[];
    actions?: ReadonlyMap<VaultItem, ItemActions>;
}

export function actionTitle(action: ItemAction, account?: string) {
    return account ? `${action.label} · ${account}` : action.label;
}
