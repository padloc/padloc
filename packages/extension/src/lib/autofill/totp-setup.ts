import type { App } from "@padloc/core/src/app";
import { parseTotpSetup, normalizeTotpSecret } from "@padloc/core/src/otp";
import { credentialVaults, loginIdentifiers } from "@padloc/core/src/credential-selection";
import { Field, FieldType } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { testSite } from "./test-site";
import { matchesItem, pickerOrigin } from "./options";

export function parseSetup(value: string, manual: boolean, origin: string) {
    if (pickerOrigin(origin) !== origin) return;
    const result = parseTotpSetup(value, manual);
    if (origin.startsWith("http:") && !testSite(origin)?.acceptsSecret(result?.secret)) return;
    return result;
}

export interface Destination {
    vaultId: string;
    itemId?: string;
    updated?: number;
    name: string;
    description: string;
    icon?: string;
    shared: boolean;
    accountMatch: boolean;
}

export function destinations(app: App, origin: string, account: string) {
    const matches: Destination[] = [];
    let create: Destination | undefined;
    for (const vault of credentialVaults(app, true)) {
        const { totpField } = vault.org ? app.getOrgFeatures(vault.org) : app.getAccountFeatures();
        if (totpField.disabled || totpField.hidden) continue;
        const shared = !!vault.org;
        if (!shared)
            create = {
                vaultId: vault.id,
                name: new URL(origin).hostname,
                description: vault.label,
                shared,
                accountMatch: false,
            };
        for (const item of vault.items) {
            if (!matchesItem(item, origin)) continue;
            const identifiers = loginIdentifiers(item).map((field) => field.value);
            matches.push({
                vaultId: vault.id,
                itemId: item.id,
                updated: item.updated.getTime(),
                shared,
                name: item.name,
                icon: item.icon,
                description: [identifiers[0], vault.label].filter(Boolean).join(" · "),
                accountMatch: !!account && identifiers.includes(account),
            });
        }
    }
    matches.sort((a, b) => Number(a.shared) - Number(b.shared) || Number(b.accountMatch) - Number(a.accountMatch));
    if (create) matches.push(create);
    return matches;
}

export async function saveSetup(app: App, origin: string, secret: string, target: Destination, itemName?: string) {
    if (parseSetup(secret, true, origin)?.secret !== secret) return false;
    const allowed = destinations(app, origin, "").find(
        (d) =>
            d.vaultId === target.vaultId &&
            d.itemId === target.itemId &&
            d.updated === target.updated &&
            d.shared === target.shared &&
            d.name === target.name &&
            d.description === target.description
    );
    if (!allowed) return false;
    const field = new Field({ type: FieldType.Totp, name: $l("One-Time Password"), value: secret });
    let id = target.itemId;
    if (!id) {
        const name = (itemName ?? target.name).trim();
        if (!name) return false;
        const created = await app.createItem({
            vault: { id: target.vaultId },
            name,
            icon: "web",
            fields: [new Field({ type: FieldType.Url, name: $l("Website"), value: origin }), field],
        });
        id = created.id;
    } else {
        const current = app.getItem(id);
        if (!current || current.vault.id !== target.vaultId) return false;
        const { item } = current;
        if (!item.fields.some((f) => f.type === FieldType.Totp && normalizeTotpSecret(f.value) === secret)) {
            await app.updateItem(item, { fields: [...item.fields, field] });
        }
    }
    const saved = app.getItem(id);
    if (!saved || saved.vault.id !== target.vaultId) return false;
    const index = saved.item.fields.findIndex(
        (f) => f.type === FieldType.Totp && normalizeTotpSecret(f.value) === secret
    );
    if (index < 0) return false;
    return { itemId: id, index, updated: saved.item.updated.getTime() };
}
