import type { App } from "@padloc/core/src/app";
import { preferredLoginOptions, type LoginAction, type LoginOption } from "@padloc/core/src/credential-selection";
import { FieldType, type Field, type VaultItem } from "@padloc/core/src/item";
import type { Vault } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import type { ItemAction, ItemActions, ItemSuggestions } from "./item-actions";
import { faviconForUrl } from "@padloc/app/src/lib/item-icon";
import { Suggestions } from "./protocol";
import { loginOptions } from "./options";

export interface ActiveTabActions {
    rows: Map<VaultItem, ItemActions>;
    origin: string;
    additionalItems: { item: VaultItem; vault: Vault }[];
}

// Related hosts are useful for display. Only the current origin's session supplies actions.
export function tabSuggestions(
    app: Pick<App, "state" | "getItemsForUrl">,
    url: string | undefined,
    actions?: ActiveTabActions,
    favicon?: string
): ItemSuggestions | undefined {
    if (!url || app.state.locked) return;
    const items = app.getItemsForUrl(url);
    if (actions?.origin !== url) actions = undefined;
    if (actions?.additionalItems.length) {
        const seen = new Set(items.map(({ item }) => item));
        for (const extra of actions.additionalItems) {
            if (seen.has(extra.item) || extra.vault.items.get(extra.item.id) !== extra.item) continue;
            items.push(extra);
            seen.add(extra.item);
        }
    }
    const summary = {
        title: new URL(url).host,
        count: items.length,
        favicon: app.state.settings.favicons ? favicon ?? (items.length ? faviconForUrl(url) : undefined) : undefined,
    };
    return { summary, items, actions: actions?.rows };
}

export function isItemDetail(path: string) {
    return /^items\/[^/]+$/.test(path);
}

export function canAutofill(path: string, params: { host?: string; search?: string }, detailItemId?: string) {
    return detailItemId !== undefined
        ? isItemDetail(path) && path === `items/${encodeURIComponent(detailItemId)}`
        : path === "items" && params.host === "true" && !params.search;
}

// Never associate a button by username, label or position in the sorted list.
// Only the unlocked extension UI can resolve these worker references.
export function listActions(
    app: Pick<App, "getVault">,
    data: Suggestions,
    choose: (event: MouseEvent | KeyboardEvent, id: string, detailItemId?: string) => void,
    highlight?: (role: LoginAction, detailItemId?: string) => () => void,
    pageFocused = true
): ActiveTabActions {
    const result: ActiveTabActions = { rows: new Map(), origin: data.origin, additionalItems: [] };
    // Index each exact item revision once per rebind. A later sync must recheck it.
    const options = new Map<VaultItem, Map<number | undefined, LoginOption>>();
    const manual = new Map<VaultItem, Map<number | undefined, LoginOption>>();
    const focused = new Map<VaultItem, LoginOption[]>();
    for (const ref of data.bindings) {
        const vault = app.getVault(ref.vaultId);
        const item = vault?.items.get(ref.itemId);
        if (!vault || !item || item.updated.getTime() !== ref.updated) continue;
        const row: ItemActions = result.rows.get(item) || { passkeys: [], fields: new Map() };
        const action = (label: string): ItemAction => ({
            id: ref.id,
            label,
            run: (event, source) => {
                if (item.updated.getTime() === ref.updated && app.getVault(ref.vaultId)?.items.get(ref.itemId) === item)
                    choose(event, ref.id, source === "detail" ? ref.itemId : undefined);
            },
        });
        if (ref.action === "passkey") {
            if (!ref.passkeyName || !item.passkeys.some((key) => key.userName === ref.passkeyName)) continue;
            if (!row.passkeys.length) result.additionalItems.push({ item, vault });
            row.passkeys.push({ ...action($l("Use Passkey")), account: ref.passkeyName });
        } else {
            const allowText =
                data.focused === "username" &&
                ref.index !== undefined &&
                item.fields[ref.index]?.type === FieldType.Text;
            const cache = allowText ? manual : options;
            let indexed = cache.get(item);
            if (!indexed) {
                const choices = loginOptions(item, data.origin, data.action, allowText);
                indexed = new Map(choices.map((option) => [option.index, option]));
                cache.set(item, indexed);
            }
            const option = indexed.get(ref.index);
            if (!option || option.action !== ref.action) continue;
            const role = ref.action;
            const fill = (label: string) => {
                const button = action(label);
                if (highlight)
                    button.highlight = (source) => highlight(role, source === "detail" ? ref.itemId : undefined);
                return button;
            };
            if (role === "login") {
                row.login = fill($l("Fill Login"));
                if (pageFocused && data.focused) row.suggested = item;
            } else if (ref.index !== undefined) {
                const field = item.fields[ref.index];
                const label =
                    ref.action === "password"
                        ? $l("Fill password")
                        : ref.action === "totp"
                        ? $l("Fill code")
                        : data.action === "email"
                        ? $l("Fill email")
                        : $l("Fill username");
                row.fields.set(field, fill(label));
                if (pageFocused && ref.action === data.focused) {
                    if (!focused.has(item)) focused.set(item, []);
                    focused.get(item)!.push(option);
                }
            }
        }
        result.rows.set(item, row);
    }
    for (const [item, choices] of focused) {
        const preferred = preferredLoginOptions(item, choices, data.focused);
        const first = preferred[0];
        if (first?.index === undefined) continue;
        const row = result.rows.get(item)!;
        // The list highlights a choice but still requires an explicit click.
        const selected = item.fields[first.index].type === FieldType.Username ? preferred[preferred.length - 1] : first;
        row.focusedField = item.fields[selected.index!];
        if (!row.login) row.suggested = row.focusedField;
    }
    return result;
}

// The detail view edits copies. Only associate them with the worker's exact
// saved fields while the read-only view still displays that revision.
export function detailActions(
    actions: ItemSuggestions["actions"],
    item: VaultItem,
    displayed: { id: string; updated: number } | undefined,
    fields: readonly Field[]
): ItemActions | undefined {
    const row = actions?.get(item);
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
