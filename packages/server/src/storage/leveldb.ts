// @ts-ignore
import level from "level";
import {
    Storage,
    StorageMutation,
    Storable,
    StorableConstructor,
    StorageListOptions,
    filterByQuery,
    sortBy,
    StorageQuery,
} from "@padloc/core/src/storage";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { Config, ConfigParam } from "@padloc/core/src/config";

export class LevelDBStorageConfig extends Config {
    @ConfigParam()
    dir: string = "./data";
}

export class LevelDBStorage implements Storage {
    private _db: any;

    constructor(public readonly config: LevelDBStorageConfig) {
        this._db = level(`${this.config.dir}`);
    }

    async close() {
        await this._db.close();
    }

    async checkHealth() {
        try {
            await this._db.get("__padloc_healthcheck__");
        } catch (error) {
            if (!error.notFound) {
                throw error;
            }
        }
    }

    async get<T extends Storable>(cls: StorableConstructor<T> | T, id: string) {
        const res = cls instanceof Storable ? cls : new cls();
        try {
            const raw = await this._db.get(`${res.kind}_${id}`);
            return res.fromJSON(raw);
        } catch (e) {
            if (e.notFound) {
                throw new Err(ErrorCode.NOT_FOUND, `Cannot find object: ${res.kind}_${id}`);
            } else {
                throw e;
            }
        }
    }

    async save<T extends Storable>(obj: T) {
        await this._db.put(`${obj.kind}_${obj.id}`, obj.toJSON());
    }

    async delete<T extends Storable>(obj: T) {
        await this._db.del(`${obj.kind}_${obj.id}`);
    }

    async batch(changes: StorageMutation[]) {
        await this._db.batch(
            changes.map(({ kind, id, data }) => {
                const key = kind + "_" + id;
                return data === null ? { type: "del", key } : { type: "put", key, value: JSON.stringify(data) };
            }),
            { sync: true }
        );
    }

    async clear() {
        throw "not implemented";
    }

    async list<T extends Storable>(
        cls: StorableConstructor<T>,
        { offset = 0, limit = Infinity, query, orderBy, orderByDirection }: StorageListOptions = {}
    ): Promise<T[]> {
        return new Promise((resolve, reject) => {
            const results: T[] = [];
            const kind = new cls().kind;
            const sort = orderBy && sortBy(orderBy, orderByDirection || "asc");

            // Restrict scans (including startup migrations) to this record kind.
            const prefix = Buffer.from(kind + "_");
            const upper = Buffer.from(prefix);
            upper[upper.length - 1]++;
            const stream = this._db.createReadStream({ gte: prefix, lt: upper });

            stream
                .on("data", ({ key, value }: { key: string; value: string }) => {
                    if (!sort && results.length >= offset + limit) {
                        return;
                    }
                    try {
                        const item = new cls().fromJSON(value);
                        if (!query || filterByQuery(item, query)) {
                            results.push(item);
                        }
                    } catch (error) {
                        // A partial result could mark an incomplete migration as finished.
                        const code = error instanceof Err ? error.code : ErrorCode.ENCODING_ERROR;
                        reject(new Err(code, `Failed to load ${key}`, { error }));
                        stream.destroy();
                    }
                })
                .on("error", (err: Error) => reject(err))
                .on("close", () => reject("Stream closed unexpectedly."))
                .on("end", () => {
                    if (sort) {
                        results.sort(sort);
                    }
                    resolve(results.slice(offset, offset + limit));
                });
        });
    }

    async count<T extends Storable>(cls: StorableConstructor<T>, query?: StorageQuery): Promise<number> {
        return this.list(cls, { query }).then((res) => res.length);
    }
}
