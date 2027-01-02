import { strict as assert } from "assert";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { suite, test } from "mocha";
import { Group, Org, OrgMember } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { MemoryStorage } from "@padloc/core/src/storage";
import { assertDirectorySyncDisabled } from "../src/directory";
import { PadlocConfig } from "../src/config";
import { init } from "../src/runtime";
import { MigratingScimDirectory } from "../src/directory-migration";
import { DatabaseMigration } from "../src/migrations";
import { migrateSpaces } from "../src/space-migration";
import { BatchStorage } from "../src/storage/transaction";
import { LevelDBStorage, LevelDBStorageConfig } from "../src/storage/leveldb";

suite("Space ID migration", () => {
    test("assigns IDs across pages without SCIM and preserves them after an interrupted upgrade", async () => {
        const storage = new MemoryStorage();
        for (let i = 101; i >= 0; i--) {
            const space = new Org();
            space.id = String(i).padStart(3, "0");
            space.members = [
                new OrgMember({ accountId: "owner", email: "owner@example.test", signature: new Uint8Array([42]) }),
            ];
            space.groups = [new Group({ name: "Team" })];
            const raw = space.toRaw();
            delete raw.members[0].id;
            delete raw.groups[0].id;
            await storage.save(new Org().fromRaw(raw));
        }
        const save = storage.save.bind(storage);
        storage.save = async (value) => {
            if (value.id === "100") throw new Error("interrupted");
            await save(value);
        };
        await assert.rejects(migrateSpaces(storage), /interrupted/);
        assert.deepEqual(
            (await storage.list(DatabaseMigration)).map((m) => m.id),
            ["directory-settings-v1"]
        );
        const first = await storage.get(Org, "000");
        assert.ok(first.members[0].id && first.groups[0].id);
        storage.save = save;
        await migrateSpaces(storage);
        assert.equal((await storage.get(Org, "000")).toJSON(), first.toJSON());
        const ids = new Set<string>();
        for (const space of await storage.list(Org)) {
            assert.equal(space.members[0].accountId, "owner");
            assert.deepEqual(space.members[0].signature, new Uint8Array([42]));
            ids.add(space.members[0].id);
            ids.add(space.groups[0].id);
        }
        assert.ok(!ids.has("") && !ids.has("owner"));
        assert.equal(ids.size, 204);
        storage.save = async () => {
            throw new Error("unexpected migration write");
        };
        await migrateSpaces(storage);
    });
});

suite("Directory migration on disk", () => {
    test("an unreadable record prevents completion until it can be migrated", async () => {
        const dir = await mkdtemp(join(tmpdir(), "padloc-unreadable-"));
        const db = new LevelDBStorage(Object.assign(new LevelDBStorageConfig(), { dir }));
        try {
            await db["_db"].put("org_test", "unreadable");
            await assert.rejects(migrateSpaces(db), /Failed to load org_test/);
            assert.deepEqual(await db.list(DatabaseMigration), []);
            await db.save(Object.assign(new Org(), { id: "test", groups: [new Group({ name: "Team" })] }));
            await migrateSpaces(db);
            assert.ok((await db.get(Org, "test")).groups[0].id);
        } finally {
            await db.close();
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("Community startup refuses legacy and migrated connections before modifying the database", async () => {
        const dir = await mkdtemp(join(tmpdir(), "padloc-downgrade-"));
        const config = new PadlocConfig();
        config.data.backend = "leveldb";
        const options = (config.data.leveldb = Object.assign(new LevelDBStorageConfig(), { dir }));
        config.attachments.backend = "memory";
        const legacy = Object.assign(new Org(), {
            id: "org",
            members: [new OrgMember({ email: "legacy@example.test" })],
            directory: { syncProvider: "scim", scim: { secret: "AQID", url: "https://example.test/tenant" } },
        });
        let db = new LevelDBStorage(options);
        try {
            await db.save(legacy);
            await db.close();
            for (const dryRun of [false, true]) {
                await assert.rejects(init(config, undefined, { dryRun }), /Enterprise server.*disable Directory Sync/);
            }
            db = new LevelDBStorage(options);
            assert.equal(await db["_db"].get("org_org"), legacy.toJSON());
            await migrateSpaces(db);
            const saved = await db["_db"].get("directoryconfig_org");
            await db.close();
            await assert.rejects(
                init(config, undefined, { dryRun: false }),
                /Enterprise server.*disable Directory Sync/
            );
            db = new LevelDBStorage(options);
            assert.equal(await db["_db"].get("directoryconfig_org"), saved);
            await db["_db"].put("directoryconfig_org", "unreadable");
            await assert.rejects(assertDirectorySyncDisabled(db), /disable Directory Sync/);
        } finally {
            await db.close();
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("atomic directory writes roll back, serialize and survive reopening LevelDB", async () => {
        const dir = await mkdtemp(join(tmpdir(), "padloc-dir-batch-"));
        const config = Object.assign(new LevelDBStorageConfig(), { dir });
        let db = new LevelDBStorage(config);
        try {
            const storage = new BatchStorage(db);
            const org = Object.assign(new Org(), { id: "test", name: "before" });
            await storage.save(org);
            await assert.rejects(
                storage.transaction(async () => {
                    await storage.delete(org);
                    await assert.rejects(storage.get(Org, org.id));
                    await storage.transaction(async () =>
                        storage.save(new MigratingScimDirectory(org.id, [{ id: "orphan" }]))
                    );
                    throw Error("abort");
                }),
                /abort/
            );
            assert.equal((await storage.get(Org, org.id)).name, "before");
            await assert.rejects(storage.get(MigratingScimDirectory, org.id));
            await Promise.all(
                ["a", "b"].map((id) =>
                    storage.transaction(async () => {
                        const current = await storage.get(Org, org.id);
                        current.name += id;
                        await storage.save(current);
                        await storage.save(new MigratingScimDirectory(org.id, [{ id: current.name }]));
                    })
                )
            );
            await db["_db"].close();
            db = new LevelDBStorage(config);
            assert.equal((await db.get(Org, org.id)).name, "beforeab");
            assert.deepEqual((await db.get(MigratingScimDirectory, org.id)).users, [{ id: "beforeab" }]);
        } finally {
            await db["_db"].close();
            await rm(dir, { recursive: true, force: true });
        }
    });

    test("projects the embedded roster once and skips all completed scans after reopening", async () => {
        const dir = await mkdtemp(join(tmpdir(), "padloc-dir-scrub-"));
        const config = Object.assign(new LevelDBStorageConfig(), { dir });
        let db = new LevelDBStorage(config);
        try {
            const users = [
                {
                    id: "user",
                    password: "discard",
                    name: { formatted: "Test", extra: "discard" },
                    emails: [{ value: "user@example.test", extra: "discard" }],
                },
            ];
            const groups = [
                { id: "team", displayName: "Team", extra: "discard", members: [{ value: "user", extra: "discard" }] },
            ];
            await db.save(new OrgProvisioning({ orgId: "legacy", metaData: { scim: { users, groups } } }));
            const save = db.save.bind(db);
            let rosterWrites = 0;
            db.save = async (value) => {
                if (value instanceof MigratingScimDirectory) rosterWrites++;
                await save(value);
            };
            await migrateSpaces(db);
            assert.equal(rosterWrites, 1);
            const record = await db.get(MigratingScimDirectory, "legacy");
            assert.ok(!(await db["_db"].get("directorydata_legacy")).includes("discard"));
            assert.deepEqual(record.users, [
                { id: "user", name: { formatted: "Test" }, emails: [{ value: "user@example.test" }] },
            ]);
            assert.deepEqual(record.groups, [{ id: "team", displayName: "Team", members: [{ value: "user" }] }]);
            await db.close();
            db = new LevelDBStorage(config);
            db.list = async () => {
                throw Error("unexpected migration scan");
            };
            db.save = async () => {
                throw Error("unexpected migration write");
            };
            await migrateSpaces(db);
        } finally {
            await db["_db"].close();
            await rm(dir, { recursive: true, force: true });
        }
    });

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
            await assert.rejects(migrateSpaces(db), /interrupted/);
            assert.equal(JSON.parse(await db["_db"].get("directoryconfig_" + id)).secret, "AQID");
            assert.ok((await db["_db"].get("org_test")).includes("AQID"));
            await db["_db"].close();
            db = new LevelDBStorage(config);
            await migrateSpaces(db);
            assert.equal(await db["_db"].get("org_test"), original);
            assert.deepEqual((await db.get(OrgProvisioning, id)).metaData, { billing: "other" });
            assert.deepEqual((await db.get(MigratingScimDirectory, id)).users, users);
            await assert.rejects(assertDirectorySyncDisabled(db), /disable Directory Sync/);
            await db["_db"].del("directoryconfig_" + id);
            await migrateSpaces(db);
            const list = db.list.bind(db);
            db.list = (cls, options) => {
                assert.notEqual(new cls().kind, "org", "completed migration should skip the legacy Space scan");
                return list(cls, options);
            };
            await assertDirectorySyncDisabled(db);
        } finally {
            await db["_db"].close();
            await rm(dir, { recursive: true, force: true });
        }
    });
});
