import type { App } from "@padloc/core/src/app";
import type { LoginAction } from "@padloc/core/src/autofill";
import { FieldType } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import type { ActiveTabActions, ItemAction, ItemActions } from "@padloc/app/src/elements/items-list";
import { Suggestions } from "./protocol";
import { loginOptions } from "./options";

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
    const result: ActiveTabActions = { rows: new Map(), additionalItems: [] };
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
            const option = loginOptions(item, data.origin, data.action, allowText).find(
                (entry) => entry.action === ref.action && entry.index === ref.index
            );
            if (!option) continue;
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
                if (
                    pageFocused &&
                    !option.manualText &&
                    ref.action === data.focused &&
                    (!row.focusedField || field.type === FieldType.Username)
                ) {
                    row.focusedField = field;
                    if (!row.login) row.suggested = field;
                }
            }
        }
        result.rows.set(item, row);
    }
    return result;
}
