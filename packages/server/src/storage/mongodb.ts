import { AsyncLocalStorage } from "node:async_hooks";
import {
    ClientSession,
    MongoClient,
    Db,
    Collection,
    CreateCollectionOptions,
    ObjectId,
    Filter,
    FindOptions,
} from "mongodb";
import {
    StorageMutation,
    Storage,
    Storable,
    StorableConstructor,
    StorageListOptions,
    StorageQuery,
} from "@padloc/core/src/storage";
import { Err, ErrorCode } from "@padloc/core/src/error";
import path from "path";
import { Config, ConfigParam } from "@padloc/core/src/config";

export class MongoDBStorageConfig extends Config {
    @ConfigParam()
    host: string = "localhost";
    @ConfigParam("number")
    port: number = 27017;
    @ConfigParam()
    username: string = "";
    @ConfigParam("string", true)
    password: string = "";
    @ConfigParam()
    authDatabase?: string;
    @ConfigParam()
    database = "padloc";
    @ConfigParam()
    protocol?: string;
    @ConfigParam("boolean")
    tls?: boolean;
    @ConfigParam()
    tlsCAFile?: string;
    @ConfigParam("boolean")
    acknowledgeWrites: boolean = true;
    @ConfigParam("number")
    maxSize?: number;
    @ConfigParam("number")
    maxDocuments?: number;
}

function queryToMongoFilter(query: StorageQuery): Filter<any> {
    switch (query.op) {
        case "and":
            return { $and: query.queries.map((q) => queryToMongoFilter(q)) };
        case "or":
            return { $or: query.queries.map((q) => queryToMongoFilter(q)) };
        case "not":
            return { $nor: [queryToMongoFilter(query.query)] };
        case "regex":
            return {
                [query.path]: {
                    $regex: query.value,
                    $options: "i",
                },
            };
        case "negex":
            return {
                [query.path]: {
                    $not: {
                        $regex: query.value,
                        $options: "i",
                    },
                },
            };
        case "eq":
        case undefined:
            return {
                [query.path]: query.value,
            };
        default:
            return {
                [query.path]: {
                    [`$${query.op}`]: query.value,
                },
            };
    }
}

type MongoRecord = { _id: string | ObjectId };

export function createMongoClient(config: MongoDBStorageConfig, authSource = config.authDatabase) {
    const { username, password, host, port, protocol = "mongodb", tls, tlsCAFile } = config;
    const endpoint = protocol === "mongodb+srv" || !port ? host : `${host}:${port}`;
    return new MongoClient(`${protocol}://${endpoint}`, {
        auth: username ? { username, password } : undefined,
        authSource: authSource || undefined,
        tls,
        tlsCAFile: tlsCAFile ? path.resolve(tlsCAFile) : undefined,
    });
}

export class MongoDBStorage implements Storage {
    readonly config: MongoDBStorageConfig;

    private _client: MongoClient;
    private _db!: Db;
    private _collections = new Map<string, Promise<Collection<MongoRecord>>>();

    constructor(config: MongoDBStorageConfig) {
        this.config = config;
        this._client = createMongoClient(config);
    }

    private async _getCollection(kind: string) {
        if (!this._collections.has(kind)) {
            this._collections.set(
                kind,
                new Promise(async (resolve, reject) => {
                    try {
                        const exists = await this._db.listCollections({ name: kind }).hasNext();

                        if (!exists) {
                            const opts: CreateCollectionOptions = {
                                writeConcern: { w: this.config.acknowledgeWrites ? 1 : -1 },
                            };
                            if (this.config.maxSize) {
                                opts.capped = true;
                                opts.size = this.config.maxSize;
                                opts.max = this.config.maxDocuments;
                            }
                            try {
                                await this._db.createCollection(kind, opts);
                            } catch (error) {
                                if (error.codeName !== "NamespaceExists") throw error;
                            }
                        }
                        resolve(this._db.collection<MongoRecord>(kind));
                    } catch (e) {
                        this._collections.delete(kind);
                        reject(e);
                    }
                })
            );
        }

        return this._collections.get(kind)!;
    }

    async init() {
        await this._client.connect();
        this._db = this._client.db(this.config.database);
    }

    private readonly sessions = new AsyncLocalStorage<{ session: ClientSession; tail: Promise<void> }>();

    // The driver requires commands on a transaction session to run sequentially.
    private async command<T>(fn: (session?: ClientSession) => Promise<T>): Promise<T> {
        const scope = this.sessions.getStore();
        if (!scope) return fn();
        const result = scope.tail.then(() => fn(scope.session));
        scope.tail = result.then(
            () => {},
            () => {}
        );
        return result;
    }

    async transaction<T>(work: () => Promise<T>): Promise<T> {
        if (this.sessions.getStore()) return work();
        return this._client.withSession(async (session) => {
            session.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });
            try {
                const result = await this.sessions.run({ session, tail: Promise.resolve() }, work);
                await session.commitTransaction();
                return result;
            } catch (error) {
                if (session.inTransaction()) await session.abortTransaction();
                if (error.hasErrorLabel?.("TransientTransactionError")) throw new Err(ErrorCode.OUTDATED_REVISION);
                throw error;
            }
        });
    }

    async supportsTransactions() {
        const info = await this._db.command({ hello: 1 });
        return !!info.setName || info.msg === "isdbgrid";
    }

    // Standalone MongoDB has no multi-document transactions. As with LevelDB,
    // support one server process. Acknowledged journal entries are replayed
    // before startup, including if a process stopped halfway through a batch.
    private get journal() {
        return this._db.collection<{ _id: string; change?: StorageMutation; count?: number }>("directoryjournal", {
            writeConcern: { w: 1, j: true },
        });
    }

    private recoveryRequired = false;
    private assertReady() {
        if (this.recoveryRequired) throw new Error("A pending storage batch requires recovery. Restart the server.");
    }

    async recoverBatch() {
        const entry = await this.journal.findOne({ _id: "pending" });
        if (entry) {
            const rows = await this.journal.find({ _id: { $ne: "pending" } }).toArray();
            if (rows.length !== entry.count || rows.some((row) => !row.change))
                throw new Error("Incomplete directory recovery journal.");
            await this.applyBatch(rows.map((row) => row.change!));
        }
        // Uncommitted staging records are safe to discard. The marker is
        // written last and removed only after all changes are durable.
        await this.journal.deleteMany({ _id: { $ne: "pending" } });
        this.recoveryRequired = false;
    }

    async batch(changes: StorageMutation[]) {
        this.assertReady();
        if (!changes.length) return;
        // A combined roster and Space can exceed MongoDB's per-document
        // limit. Stage one document per change and commit with a small marker.
        try {
            await this.journal.insertMany(changes.map((change, i) => ({ _id: String(i), change })));
            await this.journal.insertOne({ _id: "pending", count: changes.length });
            await this.applyBatch(changes);
            await this.journal.deleteMany({ _id: { $ne: "pending" } });
        } catch (error) {
            // A write acknowledgement may be lost after a durable insert.
            // Do not expose partial state or accept another batch.
            this.recoveryRequired = true;
            throw error;
        }
    }

    private async applyBatch(changes: StorageMutation[]) {
        for (const { kind, id, data } of changes) {
            const collection = await this._getCollection(kind);
            const options = { writeConcern: { w: 1, j: true } };
            if (data === null) await collection.deleteOne({ _id: id }, options);
            else await collection.replaceOne({ _id: id }, { ...data, _id: id }, { ...options, upsert: true });
        }
        await this.journal.deleteOne({ _id: "pending" });
    }

    async checkHealth() {
        this.assertReady();
        await this._db.command({ ping: 1 }, { timeoutMS: 4000 });
    }

    async get<T extends Storable>(
        cls: StorableConstructor<T> | T,
        id: string,
        { useObjectId = false }: { useObjectId?: boolean } = {}
    ) {
        this.assertReady();
        const res = cls instanceof Storable ? cls : new cls();
        const collection = await this._getCollection(res.kind);
        const raw = await this.command((session) =>
            collection.findOne({ _id: useObjectId ? new ObjectId(id) : id }, { session })
        );
        if (!raw) {
            throw new Err(ErrorCode.NOT_FOUND, `Cannot find object: ${res.kind}_${id}`);
        }
        return res.fromRaw(raw);
    }

    async save<T extends Storable>(
        obj: T,
        {
            useObjectId = false,
            acknowledge = this.config.acknowledgeWrites,
        }: { useObjectId?: boolean; acknowledge?: boolean } = {}
    ) {
        this.assertReady();
        const collection = await this._getCollection(obj.kind);
        const _id = useObjectId ? new ObjectId(obj.id) : obj.id;
        await this.command((session) =>
            collection.replaceOne(
                { _id },
                { ...obj.toRaw(), _id },
                { upsert: true, ...(session ? { session } : { writeConcern: { w: acknowledge ? 1 : 0 } }) }
            )
        );
    }

    async delete<T extends Storable>(obj: T, { useObjectId = false }: { useObjectId?: boolean } = {}) {
        this.assertReady();
        const collection = await this._getCollection(obj.kind);
        await this.command((session) =>
            collection.deleteOne({ _id: useObjectId ? new ObjectId(obj.id) : obj.id }, { session })
        );
    }

    async clear() {
        throw "not implemented";
    }

    async list<T extends Storable>(
        cls: StorableConstructor<T>,
        { offset, limit, query, orderBy, orderByDirection }: StorageListOptions = {}
    ): Promise<T[]> {
        this.assertReady();
        const kind = new cls().kind;

        const collection = await this._getCollection(kind);
        const filter = query ? queryToMongoFilter(query) : {};
        const options = {
            limit,
            skip: offset,
        } as FindOptions;

        if (orderBy) {
            options.sort = {
                [orderBy]: orderByDirection === "desc" ? -1 : 1,
            };
        }

        console.log(JSON.stringify(filter, null, 4), options);

        const rows = await this.command((session) => collection.find(filter, { ...options, session }).toArray());

        return rows.map((row) => new cls().fromRaw(row));
    }

    async count<T extends Storable>(cls: StorableConstructor<T>, query?: StorageQuery) {
        this.assertReady();
        const kind = new cls().kind;
        const collection = await this._getCollection(kind);
        const filter = query ? queryToMongoFilter(query) : {};
        return this.command((session) => collection.countDocuments(filter, { session }));
    }
}
