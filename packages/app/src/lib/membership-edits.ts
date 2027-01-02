// Store only local choices. Untouched memberships always follow the latest Space data.
export class MembershipEdits {
    private readonly edits = new Map<string, boolean>();

    constructor(private readonly current: () => string[], private readonly available: () => string[]) {}

    get hasChanges() {
        return this.edits.size > 0;
    }

    get selected() {
        const selected = new Set(this.current());
        for (const [key, include] of this.edits) {
            if (include) selected.add(key);
            else selected.delete(key);
        }
        return selected;
    }

    set(key: string, include: boolean) {
        if (this.current().includes(key) === include) this.edits.delete(key);
        else this.edits.set(key, include);
    }

    // Drop edits that were saved, applied by sync, or refer to a removed member or group.
    reconcile() {
        if (!this.hasChanges) return;
        const current = new Set(this.current());
        const available = new Set(this.available());
        for (const [key, include] of this.edits) {
            if (!available.has(key) || current.has(key) === include) this.edits.delete(key);
        }
    }

    clear() {
        this.edits.clear();
    }
}
