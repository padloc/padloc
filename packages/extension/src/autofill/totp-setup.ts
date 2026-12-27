import type { App } from "@padloc/core/src/app";
import { base32ToBytes, bytesToBase32 } from "@padloc/core/src/base32";
import { loginIdentifiers } from "@padloc/core/src/autofill";
import { Field, FieldType } from "@padloc/core/src/item";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { translate as $l } from "@padloc/locale/src/translate";
import { demoKey, matchesItem, pickerOrigin } from "./options";

function normalize(raw: string) {
    if (raw.length > 256 || !/^[a-z2-7 \t\r\n]+=*[ \t\r\n]*$/i.test(raw)) return;
    const value = raw.replace(/\s/g, "").toUpperCase();
    const key = value.replace(/=+$/, "");
    if (key.length < 16 || key.length > 128 || (key !== value && value.length !== Math.ceil(key.length / 8) * 8))
        return;
    if (bytesToBase32(base32ToBytes(key)) === key) return key;
}

// A Totp field stores only a Base32 key. Reject provisioning settings
// the field cannot reproduce instead of silently generating incorrect codes.
export function parseSetup(value: string, manual: boolean, origin: string) {
    if (value.length > 2048 || pickerOrigin(origin) !== origin) return;
    let key = value,
        account = "";
    if (!manual) {
        if (!/^otpauth:\/\/totp\/[^/?#]+\?[^#]+$/i.test(value) || /[\u0000-\u001f]/.test(value)) return;
        try {
            const url = new URL(value);
            const params = url.searchParams;
            for (const name of params.keys()) {
                if (
                    !["secret", "issuer", "digits", "period", "algorithm"].includes(name) ||
                    params.getAll(name).length !== 1
                )
                    return;
            }
            if (
                (params.get("algorithm") ?? "SHA1").toUpperCase() !== "SHA1" ||
                (params.get("digits") ?? "6") !== "6" ||
                (params.get("period") ?? "30") !== "30"
            )
                return;
            key = params.get("secret") || "";
            const label = decodeURIComponent(url.pathname.slice(1)).trim();
            if (!label || label.length > 180 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(label))
                return;
            account = label.slice(label.indexOf(":") + 1).trim();
            if (!account) return;
        } catch {
            return;
        }
    }
    const secret = normalize(key);
    if (!secret || (origin.startsWith("http:") && secret !== demoKey)) return;
    return { secret, account };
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
    for (const vault of passkeyVaults(app, true)) {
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
        if (!item.fields.some((f) => f.type === FieldType.Totp && normalize(f.value) === secret)) {
            await app.updateItem(item, { fields: [...item.fields, field] });
        }
    }
    const saved = app.getItem(id);
    if (!saved || saved.vault.id !== target.vaultId) return false;
    const index = saved.item.fields.findIndex((f) => f.type === FieldType.Totp && normalize(f.value) === secret);
    if (index < 0) return false;
    return { itemId: id, index, updated: saved.item.updated.getTime() };
}
