import { Serializable } from "./encoding";
import { Err, ErrorCode } from "./error";

/**
 * Base class for objects intended to be used in conjunction with an
 * implementation of the [[Storage]] interface.
 */
export abstract class Storable extends Serializable {
    abstract id: string;
}

type Primitive = string | number | boolean | null | undefined;

export type StorageQuery =
    | {
          op?: "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
          path: string;
          value: Primitive;
      }
    | {
          op: "regex" | "negex";
          path: string;
          value: string;
      }
    | {
          op: "and" | "or";
          queries: StorageQuery[];
      }
    | {
          op: "not";
          query: StorageQuery;
      };

/**
 * Generic type representing the constructor of a class extending [[Storable]]
 */
export type StorableConstructor<T extends Storable> = new (...args: any[]) => T;

export interface StorageListOptions {
    offset?: number;
    limit?: number;
    query?: StorageQuery;
    orderBy?: string;
    orderByDirection?: "asc" | "desc";
}

export function getPath(obj: any, path: string): any {
    const [prop, ...rest] = path.split(".");
    const sub = obj[prop];
    return sub && rest.length ? getPath(sub, rest.join(".")) : sub;
}

export function filterByQuery<T>(obj: T, query: StorageQuery): boolean {
    switch (query.op) {
        case "and":
            return query.queries.every((q) => filterByQuery(obj, q));
        case "or":
            return query.queries.some((q) => filterByQuery(obj, q));
        case "not":
            return !filterByQuery(obj, query.query);
        case "regex":
            return new RegExp(query.value).test(getPath(obj, query.path));
        case "negex":
            return !new RegExp(query.value).test(getPath(obj, query.path));
        case "gt":
            return query.value ? getPath(obj, query.path) > query.value : false;
        case "gte":
            return query.value ? getPath(obj, query.path) >= query.value : false;
        case "lt":
            return query.value ? getPath(obj, query.path) < query.value : false;
        case "lte":
            return query.value ? getPath(obj, query.path) <= query.value : false;
        case "ne":
            return (getPath(obj, query.path) ?? null) !== query.value;
        default:
            return (getPath(obj, query.path) ?? null) === query.value;
    }
}

export function sortBy<T>(path: string, direction: "asc" | "desc") {
    return (a: T, b: T) => {
        const valA = getPath(a, path);
        const valB = getPath(b, path);
        if (direction === "asc") {
            return valA < valB ? -1 : valA > valB ? 1 : 0;
        } else {
            return valA < valB ? 1 : valA > valB ? -1 : 0;
        }
    };
}

export interface StorageEvent {
    action: "get" | "create" | "update" | "delete";
    object: Storable;
    before?: Storable;
}

/**
 * Generic interface for data storage
 */
export interface Storage {
    /** Execute related point reads and writes atomically. Nested calls join the same transaction. */
    transaction?<T>(work: () => Promise<T>): Promise<T>;

    /** Saves an object to the storage */
    save<T extends Storable>(obj: T): Promise<void>;

    /** Retrieves an object of type `T` based on its `id`*/
    get<T extends Storable>(cls: StorableConstructor<T> | T, id: string): Promise<T>;

    /** Deletes an object */
    delete<T extends Storable>(obj: T): Promise<void>;

    /** Deletes all data in this storage */
    clear(): Promise<void>;

    /** Retrieves an object of type `T` based on its `id`*/
    list<T extends Storable>(cls: StorableConstructor<T>, opts?: StorageListOptions): Promise<T[]>;

    count<T extends Storable>(cls: StorableConstructor<T>, query?: StorageQuery): Promise<number>;
}

export class VoidStorage implements Storage {
    async save<T extends Storable>(_obj: T) {}
    async get<T extends Storable>(_cls: StorableConstructor<T> | T, _id: string): Promise<T> {
        throw new Err(ErrorCode.NOT_FOUND);
    }
    async delete<T extends Storable>(_obj: T) {}
    async clear() {}
    async list<T extends Storable>(_cls: StorableConstructor<T>, _opts?: StorageListOptions) {
        return [];
    }
    async count<T extends Storable>(_cls: StorableConstructor<T>, _query?: StorageQuery): Promise<number> {
        return 0;
    }
}

export interface StorageMutation {
    kind: string;
    id: string;
    data: object | null;
}

/** Basic in-memory storage. Useful for testing purposes. */
export class MemoryStorage implements Storage {
    private _storage = new Map<string, object>();

    async batch(changes: StorageMutation[]) {
        for (const { kind, id, data } of changes) {
            const key = kind + "_" + id;
            if (data === null) this._storage.delete(key);
            else this._storage.set(key, data);
        }
    }

    async save<T extends Storable>(obj: T) {
        this._storage.set(`${obj.kind}_${obj.id}`, structuredClone(obj.toRaw()));
    }

    async get<T extends Storable>(cls: StorableConstructor<T> | T, id: string) {
        const res = cls instanceof Storable ? cls : new cls();
        const raw = this._storage.get(`${res.kind}_${id}`);
        if (!raw) {
            throw new Err(ErrorCode.NOT_FOUND);
        }
        return res.fromRaw(structuredClone(raw));
    }

    async delete<T extends Storable>(obj: T) {
        this._storage.delete(`${obj.kind}_${obj.id}`);
    }

    async clear() {
        this._storage.clear();
    }

    async list<T extends Storable>(
        cls: StorableConstructor<T>,
        { offset = 0, limit = Infinity, query, orderBy, orderByDirection }: StorageListOptions = {}
    ): Promise<T[]> {
        const results: T[] = [];
        const sort = orderBy && sortBy(orderBy, orderByDirection || "asc");
        const kind = new cls().kind;
        const iter = this._storage[Symbol.iterator]();

        for (let next = iter.next(); !next.done && (sort || results.length < offset + limit); next = iter.next()) {
            const [key, value] = next.value;
            if (!key.startsWith(kind + "_")) continue;
            const item = new cls().fromRaw(value);
            if (!query || filterByQuery(item, query)) {
                results.push(item);
            }
        }

        if (sort) {
            results.sort(sort);
        }

        return results.slice(offset, offset + limit);
    }

    async count<T extends Storable>(cls: StorableConstructor<T>, query?: StorageQuery): Promise<number> {
        return this.list(cls, { query }).then((res) => res.length);
    }
}

export async function getOptional<T extends Storable>(storage: Storage, cls: StorableConstructor<T>, id: string) {
    try {
        return await storage.get(cls, id);
    } catch (error) {
        if (error.code !== ErrorCode.NOT_FOUND) {
            throw error;
        }
        return undefined;
    }
}

export function inTransaction<T>(storage: Storage, work: () => Promise<T>): Promise<T> {
    return storage.transaction ? storage.transaction(work) : work();
}
