import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { AsDate } from "@padloc/core/src/encoding";
import { Group, Org, OrgMember, OrgMemberStatus } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { getOptional, inTransaction, Storable } from "@padloc/core/src/storage";
import { assertDirectorySyncDisabled } from "@padloc/server/src/directory";
import { DatabaseMigration } from "@padloc/server/src/migrations";
import { migrateSpaces } from "@padloc/server/src/space-migration";
import { finishDirectoryMigration } from "../src/directory/scim/migration";
import { DirectoryLinks } from "../src/directory/store";
import { ScimConfig } from "../src/directory/scim/data";
import { selectedBackends, storageFixture, withFailedSave } from "./storage/fixture";
import { scimTests } from "./storage/scim";

class SampleRecord extends Storable {
    @AsDate()
    updated = new Date("2026-01-01T12:34:56.789Z");
    details = { active: true };
    constructor(public id = "", public name = "") {
        super();
    }
}

for (const backend of selectedBackends()) {
    suite("Storage integration (" + backend + ")", function () {
        this.timeout(30000);
        const db = storageFixture(backend);

        test("round-trips typed records and filters before sorting and paginating", async () => {
            const { storage } = db.server;
            const saved = new SampleRecord("1", "Delta");
            await storage.save(saved);
            saved.details.active = false;
            const excluded = new SampleRecord("2", "Charlie");
            excluded.details.active = false;
            await storage.save(excluded);
            await storage.save(new SampleRecord("3", "Alpha"));
            await storage.save(new SampleRecord("4", "Bravo"));
            await storage.save(new SampleRecord("5", "Echo"));

            const { storage: reopened } = await db.reopen();
            const record = await reopened.get(SampleRecord, "1");
            assert.ok(record instanceof SampleRecord);
            assert.deepEqual(record.updated, saved.updated);
            assert.equal(record.details.active, true);
            const query = { path: "details.active", value: true };
            assert.equal(await reopened.count(SampleRecord, query), 4);
            const page = await reopened.list(SampleRecord, {
                query,
                orderBy: "name",
                orderByDirection: "desc",
                offset: 1,
                limit: 2,
            });
            assert.deepEqual(
                page.map((row) => row.id),
                ["1", "4"]
            );
        });

        test("can write a new record type after a transaction has read existing data", async () => {
            const { storage } = db.server;
            await storage.save(new SampleRecord("one"));
            await inTransaction(storage, async () => {
                const row = await storage.get(SampleRecord, "one");
                assert.equal(await getOptional(storage, DatabaseMigration, row.id), undefined);
                await storage.save(new DatabaseMigration(row.id));
            });
            assert.equal((await storage.get(DatabaseMigration, "one")).id, "one");
        });

        test("nested writes and deletes commit or roll back with the outer transaction", async () => {
            const { storage } = db.server;
            const old = new SampleRecord("old");
            await storage.save(old);
            async function change() {
                await storage.save(new SampleRecord("new"));
                await inTransaction(storage, async () => {
                    assert.equal((await storage.get(SampleRecord, "new")).id, "new");
                    await storage.delete(old);
                });
                assert.equal(await getOptional(storage, SampleRecord, "old"), undefined);
            }
            await assert.rejects(
                inTransaction(storage, async () => {
                    await change();
                    throw new Error("cancel");
                }),
                /cancel/
            );
            assert.equal((await storage.get(SampleRecord, "old")).id, "old");
            assert.equal(await getOptional(storage, SampleRecord, "new"), undefined);
            await inTransaction(storage, change);
            const { storage: reopened } = await db.reopen();
            assert.equal(await getOptional(reopened, SampleRecord, "old"), undefined);
            assert.equal((await reopened.get(SampleRecord, "new")).id, "new");
        });

        test("resumes a legacy SCIM migration after an interruption and persists completion markers", async () => {
            const { storage } = db.server;
            const email = "member@example.test";
            const org = Object.assign(new Org(), {
                id: "space",
                members: [
                    new OrgMember({ email, accountId: "member", status: OrgMemberStatus.Active, updated: new Date() }),
                ],
                groups: [new Group({ name: "Design", members: [{ email }] })],
                directory: { syncProvider: "scim", scim: { url: "https://example.test/space", secret: "AQID" } },
            });
            await storage.save(org);
            await storage.save(
                new OrgProvisioning({
                    orgId: org.id,
                    metaData: {
                        other: "preserve",
                        scim: {
                            users: [{ id: "user", userName: email, active: false }],
                            groups: [{ id: "group", displayName: "Design", members: [{ value: "user" }] }],
                        },
                    },
                })
            );
            await assert.rejects(assertDirectorySyncDisabled(storage), /disable Directory Sync/);
            await assert.rejects(
                withFailedSave(storage, "directorylinks", () => migrateSpaces(storage)),
                /interrupted directorylinks/
            );
            const partial = await storage.get(Org, org.id);
            assert.ok(partial.members[0].id && partial.groups[0].id);
            assert.equal(await getOptional(storage, DatabaseMigration, "directory-rosters-v1"), undefined);

            const { storage: next } = await db.reopen();
            await migrateSpaces(next);
            await finishDirectoryMigration(next);
            const config = await next.get(ScimConfig, org.id);
            assert.equal(config.url, org.directory.scim.url);
            assert.deepEqual(config.secret, new Uint8Array([1, 2, 3]));
            assert.deepEqual((await next.get(OrgProvisioning, org.id)).metaData, { other: "preserve" });
            const links = await next.get(DirectoryLinks, org.id);
            assert.equal(links.users[0].memberId, partial.members[0].id);
            assert.equal(links.groups[0].groupId, partial.groups[0].id);
            const migrated = await next.get(Org, org.id);
            assert.ok(migrated.isSuspended({ email }));

            const { storage: restarted } = await db.reopen();
            const completed = (await restarted.list(DatabaseMigration)).map((marker) => marker.id);
            for (const id of [
                "directory-settings-v1",
                "member-and-group-ids",
                "directory-rosters-v1",
                "directory-deactivations-v1",
            ]) {
                assert.ok(completed.includes(id), "Missing migration marker " + id);
            }
            await migrateSpaces(restarted);
            await finishDirectoryMigration(restarted);
            assert.equal((await restarted.get(Org, org.id)).revision, migrated.revision);
            assert.deepEqual(await restarted.get(DirectoryLinks, org.id), links);
        });

        scimTests(db);
    });
}
