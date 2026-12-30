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

// Each view owns its preview. Releasing a pointer or recycling a row must
// tear down the old preview without invoking the underlying action.
export class ActionPreview {
    private active?: { button: HTMLElement; clear: () => void };

    constructor(private source?: "detail") {}

    start(event: PointerEvent, action?: ItemAction) {
        this.clear();
        if (event.isTrusted && event.pointerType === "mouse" && action?.highlight)
            this.active = { button: event.currentTarget as HTMLElement, clear: action.highlight(this.source) };
    }

    clear = () => {
        this.active?.clear();
        this.active = undefined;
    };

    check(visible = true) {
        if (!visible || !this.active?.button.isConnected) this.clear();
    }

    run(event: MouseEvent | KeyboardEvent, action: ItemAction) {
        event.stopPropagation();
        this.clear();
        action.run(event, this.source);
    }
}
