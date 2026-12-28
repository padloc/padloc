import { strict as assert } from "assert";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { suite, test } from "mocha";
import { Org } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { DirectoryConfig, DirectoryStore, migrateDirectories, ScimDirectory } from "../src/directory";
import { LevelDBStorage, LevelDBStorageConfig } from "../src/storage/leveldb";

suite("Directory migration on disk", () => {
    test("recovers from interrupted writes and never resurrects revoked credentials on restart", async () => {
        const dir = await mkdtemp(join(tmpdir(), "padloc-directory-"));
        const config = Object.assign(new LevelDBStorageConfig(), { dir });
        let db = new LevelDBStorage(config);
        try {
            const id = "test";
            const org = Object.assign(new Org(), { id, revision: "unchanged" });
            const original = org.toJSON();
            await db.save(
                Object.assign(org, {
                    directory: {
                        syncProvider: "scim",
                        syncMembers: false,
                        syncGroups: true,
                        scim: { url: "https://directory.example.test/test", secret: "AQID", secretToken: "AQID" },
                    },
                })
            );
            const users = [{ id: "original" }];
            await db.save(
                new OrgProvisioning({ orgId: id, metaData: { scim: { users, groups: [] }, billing: "other" } })
            );
            const save = db.save.bind(db);
            db.save = async (value) => {
                if (value.kind === "org") throw new Error("interrupted");
                await save(value);
            };
            await assert.rejects(migrateDirectories(db), /interrupted/);
            assert.deepEqual((await db.get(DirectoryConfig, id)).secret, new Uint8Array([1, 2, 3]));
            assert.ok((await db["_db"].get("org_test")).includes("AQID"));
            await db["_db"].close();
            db = new LevelDBStorage(config);
            await migrateDirectories(db);
            assert.equal(await db["_db"].get("org_test"), original);
            assert.deepEqual((await db.get(OrgProvisioning, id)).metaData, { billing: "other" });
            assert.deepEqual((await db.get(ScimDirectory, id)).users, users);
            const store = new DirectoryStore(db);
            await store.disable(id);
            await migrateDirectories(db);
            assert.equal((await store.get(id)).enabled, false);
        } finally {
            await db["_db"].close();
            await rm(dir, { recursive: true, force: true });
        }
    });
});
