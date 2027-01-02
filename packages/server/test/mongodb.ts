import { strict as assert } from "assert";
import { mock } from "node:test";
import { afterEach, beforeEach, suite, test } from "mocha";
import { Collection, Db, MongoClient } from "mongodb";
import { LogEvent } from "@padloc/core/src/logging";
import { Org } from "@padloc/core/src/org";
import { PadlocConfig } from "../src/config";
import { init } from "../src/runtime";
import { createMongoClient, MongoDBStorage, MongoDBStorageConfig } from "../src/storage/mongodb";

suite("MongoDB client configuration", () => {
    test("keeps the port and authentication database separate", () => {
        const config = new MongoDBStorageConfig();
        config.port = 27018;
        config.username = "test";
        config.authDatabase = "accounts";
        const client = createMongoClient(config);
        assert.equal(client.options.hosts[0].port, 27018);
        assert.equal(client.options.credentials?.source, "accounts");
    });

    test("honors SRV discovery without adding the default port", () => {
        const config = new MongoDBStorageConfig();
        config.protocol = "mongodb+srv";
        config.host = "db.example.test";
        const client = createMongoClient(config);
        assert.equal(client.options.srvHost, config.host);
        assert.equal(client.options.tls, true);
    });

    test("allows unauthenticated local connections", () => {
        const client = createMongoClient(new MongoDBStorageConfig());
        assert.equal(client.options.credentials, undefined);
    });
});

suite("MongoDB server storage", () => {
    let config: PadlocConfig;

    beforeEach(() => {
        config = new PadlocConfig();
        config.data.backend = "mongodb";
        config.data.mongodb = new MongoDBStorageConfig();
        config.attachments.backend = "memory";
        mock.method(MongoClient.prototype, "connect", async () => {});
        mock.method(Collection.prototype, "find", () => ({ toArray: async () => [] }));
    });

    afterEach(() => mock.reset());

    test("Community checks for a saved connection without creating collections and closes on refusal", async () => {
        mock.method(Db.prototype, "command", async () => ({ setName: "rs0" }));
        const close = mock.method(MongoClient.prototype, "close");
        const create = mock.method(Db.prototype, "createCollection", async () => assert.fail("unexpected write"));
        mock.method(Collection.prototype, "find", function (this: Collection) {
            assert.equal(this.collectionName, "directoryconfig");
            return { toArray: async () => [{ id: "org", syncMembers: false, syncGroups: false }] };
        });
        await assert.rejects(init(config, undefined, { dryRun: true }), /disable Directory Sync/);
        assert.equal(create.mock.callCount(), 0);
        assert.equal(close.mock.callCount(), 1);
    });

    test("rejects standalone data storage even without SCIM and closes the client", async () => {
        mock.method(Db.prototype, "command", async () => ({ ok: 1 }));
        const close = mock.method(MongoClient.prototype, "close");
        await assert.rejects(
            init(config, undefined, { dryRun: true }),
            /PL_DATA_BACKEND=mongodb requires .*replica set/
        );
        assert.equal(close.mock.callCount(), 1);
    });

    for (const topology of [{ setName: "rs0" }, { msg: "isdbgrid" }]) {
        test(`accepts ${topology.setName ? "replica sets" : "sharded clusters"} for data storage`, async () => {
            const command = mock.method(Db.prototype, "command", async () => ({ ok: 1, ...topology }));
            const server = await init(config, undefined, { dryRun: true });
            assert.deepEqual(command.mock.calls[0].arguments[0], { hello: 1 });
            assert.ok(server.storage instanceof MongoDBStorage);
        });
    }

    test("waits for majority acknowledgement before subsequent snapshot reads", async () => {
        mock.method(Db.prototype, "command", async () => ({ setName: "rs0" }));
        mock.method(Db.prototype, "listCollections", () =>
            assert.fail("ordinary writes must not create collections separately")
        );
        const replace = mock.method(Collection.prototype, "replaceOne", async () => {});
        const { storage } = await init(config, undefined, { dryRun: true });
        await storage.save(Object.assign(new Org(), { id: "org" }));
        assert.deepEqual(replace.mock.calls[0].arguments[2]?.writeConcern, { w: "majority" });
    });

    test("creates a capped collection only once for concurrent log writes", async () => {
        const settings = new MongoDBStorageConfig();
        settings.maxSize = 4096;
        settings.maxDocuments = 10;
        mock.method(Db.prototype, "listCollections", () => ({ hasNext: async () => false }));
        const create = mock.method(Db.prototype, "createCollection", async () => {});
        mock.method(Collection.prototype, "replaceOne", async () => {});
        const storage = new MongoDBStorage(settings);
        await storage.init();
        try {
            await Promise.all(["a", "b"].map((id) => storage.save(Object.assign(new LogEvent(), { id }))));
            assert.equal(create.mock.callCount(), 1);
            assert.deepEqual(create.mock.calls[0].arguments[1], {
                capped: true,
                size: 4096,
                max: 10,
                writeConcern: { w: 1 },
            });
        } finally {
            await storage.close();
        }
    });

    test("allows standalone MongoDB for logging", async () => {
        config.data.backend = "memory";
        config.logging.backend = "mongodb";
        config.logging.mongodb = new MongoDBStorageConfig();
        const command = mock.method(Db.prototype, "command", async () => ({ ok: 1 }));
        await init(config, undefined, { dryRun: true });
        assert.equal(command.mock.callCount(), 0);
    });
});
