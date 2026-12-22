import { Serializable } from "./encoding";
import { Passkey, orderPasskeys } from "./passkey";
import { AuditResult, VaultItem } from "./item";

/**
 * A collection of vault items items, used for consolidating changes made independently
 * across multiple instances through "merging".
 */
export class VaultItemCollection extends Serializable implements Iterable<VaultItem> {
    /** Number of items in this VaultItemCollection */
    get size() {
        return this._items.size;
    }

    get hasChanges() {
        return !!this._changes.size;
    }

    /** Aggregated list of tags assigned to the items in this collection */
    get tags(): string[] {
        const tags = new Set<string>();
        for (const r of this) {
            for (const t of r.tags) {
                tags.add(t);
            }
        }
        return [...tags];
    }

    private _items: Map<string, VaultItem>;
    private _changes = new Map<string, Date>();

    // IDs at the first local edit distinguish additions from concurrent deletions.
    private _passkeyBase = new Map<string, string[]>();
    private _passkeyOnly = new Set<string>();

    constructor(items: VaultItem[] = []) {
        super();
        this._items = new Map(items.map((item) => [item.id, item] as [string, VaultItem]));
    }

    /** Get an item with a given `id` */
    get(id: string) {
        return this._items.get(id) || null;
    }

    /**
     * Updates one or more items based on their id. If no item with the same id
     * exists, the item will be added to the collection
     */
    update(...items: VaultItem[]) {
        for (const item of items) {
            const previous = this.get(item.id);
            if (previous && !this._changes.has(item.id)) this._rememberPasskeys(previous);
            this._passkeyOnly.delete(item.id);
            item.updated = new Date();
            this._items.set(item.id, item);
            this._changes.set(item.id, item.updated);
        }
    }

    private _rememberPasskeys(item: VaultItem) {
        this._passkeyBase.set(
            item.id,
            item.passkeys.map((p) => p.credentialId)
        );
    }

    /** Attach a credential without modifying the existing fields, history or expiration. */
    addPasskey(id: string, passkey: Passkey) {
        const item = this.get(id);
        if (!item || item.passkeys.some((p) => p.credentialId === passkey.credentialId)) return false;
        if (!this._changes.has(id)) {
            this._rememberPasskeys(item);
            this._passkeyOnly.add(id);
        }
        item.passkeys = [passkey, ...item.passkeys];
        this._changes.set(id, new Date());
        return true;
    }

    /** Usage syncs without resetting the modification date or item expiration. */
    recordPasskeyUse(id: string, credentialId: string, used = new Date()) {
        const item = this.get(id);
        const passkey = item?.passkeys.find((p) => p.credentialId === credentialId);
        if (!item || !passkey || (passkey.lastUsed && passkey.lastUsed >= used)) {
            return false;
        }
        passkey.lastUsed = used;
        if (!this._changes.has(id)) {
            this._rememberPasskeys(item);
            this._passkeyOnly.add(id);
        }
        this._changes.set(id, used);
        return true;
    }

    /** Cache derived audit metadata only while the audited item is still current. */
    setAuditResults(item: VaultItem, results: AuditResult[]): boolean {
        if (this.get(item.id) !== item) {
            return false;
        }
        item.auditResults = results;
        item.lastAudited = new Date();
        return true;
    }

    /**
     * Removes one or more items based on their id.
     */
    remove(...items: VaultItem[]) {
        for (const item of items) {
            this._passkeyOnly.delete(item.id);
            this._passkeyBase.delete(item.id);
            this._items.delete(item.id);
            this._changes.set(item.id, new Date());
        }
    }

    /**
     * Merges in changes from another [[VaultItemCollection]] instance.
     */
    merge(coll: VaultItemCollection) {
        for (const item of this) {
            if (!coll.get(item.id) && (!this._changes.has(item.id) || this._passkeyOnly.has(item.id))) {
                this._items.delete(item.id);
                this._clearChange(item.id);
            }
        }

        for (const remote of coll) {
            const id = remote.id;
            if (!this._changes.has(id)) {
                this._items.set(id, remote);
                continue;
            }
            const local = this.get(id);
            if (!local) continue;

            // Merge credentials independently of field edits. Keep the latest use of each
            // surviving credential and never reintroduce a credential removed on either side.
            const base = this._passkeyBase.get(id);
            if (!base) continue;
            const pending = new Map(local.passkeys.map((p) => [p.credentialId, p]));
            const original = new Set(base);
            const merged: Passkey[] = [];
            let changed = false;
            for (const key of remote.passkeys) {
                const ours = pending.get(key.credentialId);
                if (!ours && original.has(key.credentialId)) {
                    changed = true;
                    continue;
                }
                pending.delete(key.credentialId);
                if (ours?.lastUsed && (!key.lastUsed || ours.lastUsed > key.lastUsed)) {
                    key.lastUsed = ours.lastUsed;
                    changed = true;
                }
                merged.push(key);
            }
            // Keep pending additions in their local order, ahead of the remote list.
            const additions = [...pending.values()].filter((key) => !original.has(key.credentialId));
            if (additions.length) {
                merged.unshift(...additions);
                changed = true;
            }
            const target = this._passkeyOnly.has(id) ? remote : local;
            this._rememberPasskeys(remote);
            // Only override the remote order if we moved surviving credentials locally.
            const order = local.passkeys.map((key) => key.credentialId);
            const surviving = new Set(order);
            const before = base.filter((id) => surviving.has(id));
            const reordered = order.filter((id) => original.has(id)).some((id, i) => id !== before[i]);
            target.passkeys = reordered ? orderPasskeys(merged, order) : merged;
            this._items.set(id, target);
            if (!changed && this._passkeyOnly.has(id)) this._clearChange(id);
        }
    }

    private _clearChange(id: string) {
        this._changes.delete(id);
        this._passkeyOnly.delete(id);
        this._passkeyBase.delete(id);
    }

    clearChanges(before?: Date) {
        for (const [id, changed] of this._changes.entries()) {
            if (!before || changed <= before) {
                this._clearChange(id);
            }
        }
    }

    /** Capture pending edits by their Date objects, which are replaced on each edit. */
    changeSnapshot() {
        return new Map(this._changes);
    }

    /** Acknowledge only edits still matching that snapshot. */
    clearSyncedChanges(snapshot: Map<string, Date>) {
        for (const [id, changed] of snapshot) {
            // A newer edit replaces the Date object even when the clock has not advanced.
            if (this._changes.get(id) === changed) {
                this._clearChange(id);
            }
        }
    }

    protected _toRaw(version: string) {
        return {
            items: Array.from(this).map((item) => item.toRaw(version)),
            changes: [...this._changes],
            ...(this._passkeyBase.size ? { passkeyBase: [...this._passkeyBase] } : {}),
            ...(this._passkeyOnly.size ? { passkeyOnly: [...this._passkeyOnly] } : {}),
        };
    }

    protected _fromRaw({ items, changes, passkeyOnly, passkeyBase, usageOnly }: any) {
        this._passkeyOnly = new Set(passkeyOnly ?? usageOnly);
        this._passkeyBase = new Map(passkeyBase);
        this._items = new Map(
            items.map((item: any) => [item.id, new VaultItem().fromRaw(item)] as [string, VaultItem])
        );
        for (const id of this._passkeyOnly) {
            const item = this.get(id);
            if (item && !this._passkeyBase.has(id)) this._rememberPasskeys(item);
        }
        this._changes = new Map<string, Date>(
            changes && changes.map(([id, date]: [string, string]) => [id, new Date(date)])
        );
    }

    [Symbol.iterator]() {
        return this._items.values();
    }
}
