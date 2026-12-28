import { AsyncLocalStorage } from "node:async_hooks";
import { ErrorCode, Err } from "@padloc/core/src/error";
import {
    Storage,
    StorageMutation,
    Storable,
    StorableConstructor,
    StorageListOptions,
    StorageQuery,
} from "@padloc/core/src/storage";

// One writer for single-process backends. LevelDB locks its database directory
// and publishes a batch atomically, including after process interruption.
export class BatchStorage implements Storage {
    private readonly pending = new AsyncLocalStorage<Map<string, StorageMutation>>();
    private tail = Promise.resolve();
    private publishing?: Promise<void>;

    constructor(private readonly backend: Storage & { batch(changes: StorageMutation[]): Promise<void> }) {}

    async transaction<T>(work: () => Promise<T>): Promise<T> {
        if (this.pending.getStore()) return work();
        const previous = this.tail;
        let release!: () => void;
        this.tail = new Promise<void>((resolve) => (release = resolve));
        await previous;
        try {
            const writes = new Map<string, StorageMutation>();
            const result = await this.pending.run(writes, work);
            if (writes.size) {
                this.publishing = this.backend.batch([...writes.values()]);
                try {
                    await this.publishing;
                } finally {
                    this.publishing = undefined;
                }
            }
            return result;
        } finally {
            release();
        }
    }

    async get<T extends Storable>(cls: StorableConstructor<T> | T, id: string) {
        const writes = this.pending.getStore();
        if (!writes) {
            await this.publishing;
            return this.backend.get(cls, id);
        }
        const obj = cls instanceof Storable ? cls : new cls();
        const pending = writes.get(obj.kind + "_" + id);
        if (!pending) return this.backend.get(cls, id);
        if (pending.data === null) throw new Err(ErrorCode.NOT_FOUND);
        return obj.fromRaw(structuredClone(pending.data));
    }

    async save<T extends Storable>(obj: T) {
        const writes = this.pending.getStore();
        if (!writes) {
            await this.publishing;
            return this.backend.save(obj);
        }
        const { id, kind } = obj;
        writes.set(kind + "_" + id, { id, kind, data: structuredClone(obj.toRaw()) });
    }

    async delete<T extends Storable>(obj: T) {
        const writes = this.pending.getStore();
        if (!writes) {
            await this.publishing;
            return this.backend.delete(obj);
        }
        const { id, kind } = obj;
        writes.set(kind + "_" + id, { id, kind, data: null });
    }

    clear() {
        return this.backend.clear();
    }
    async list<T extends Storable>(cls: StorableConstructor<T>, options?: StorageListOptions) {
        await this.publishing;
        return this.backend.list(cls, options);
    }
    async count<T extends Storable>(cls: StorableConstructor<T>, query?: StorageQuery) {
        await this.publishing;
        return this.backend.count(cls, query);
    }
}
