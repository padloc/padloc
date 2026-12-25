import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { createMongoClient, MongoDBStorageConfig } from "../src/storage/mongodb";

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
