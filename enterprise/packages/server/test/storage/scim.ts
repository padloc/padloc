import { strict as assert } from "node:assert";
import { AddressInfo } from "node:net";
import { beforeEach, suite, test } from "mocha";
import { Account } from "@padloc/core/src/account";
import { Auth } from "@padloc/core/src/auth";
import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { ErrorCode } from "@padloc/core/src/error";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Controller, Server } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { getOptional, Storage } from "@padloc/core/src/storage";
import { assertDirectorySyncDisabled } from "@padloc/server/src/directory";
import { DirectorySync } from "../../src/directory/sync";
import { DirectoryLinks, DirectoryRevision } from "../../src/directory/store";
import { ScimServer, ScimServerConfig } from "../../src/directory/scim/server";
import { storageFixture, withFailedSave } from "./fixture";

const orgId = "space";
const email = "member@example.test";
const params = new UpdateDirectorySettingsParams({ orgId });
const userData = (userName: string) => ({ userName, name: { formatted: "Member" } });

async function createSpace(storage: Storage) {
    const owner = new OrgMember({
        id: "membership",
        accountId: "owner",
        email: "owner@example.test",
        role: OrgRole.Owner,
        status: OrgMemberStatus.Active,
        updated: new Date(),
    });
    const space = Object.assign(new Org(), { id: orgId, name: "Team", revision: "initial", members: [owner] });
    await storage.save(space);
    await storage.save(Object.assign(new Account(), { id: owner.accountId, email: owner.email, orgs: [space.info] }));
    await storage.save(new OrgProvisioning({ orgId }));
}

async function ownerContext({ storage }: Server) {
    return {
        id: "owner",
        account: await storage.get(Account, "owner"),
        auth: new Auth(),
        session: new Session(),
        provisioning: new Provisioning({ orgs: [await storage.get(OrgProvisioning, orgId)] }),
    };
}

type Request = (token: string, method: string, path: string, status: number, body?: object) => Promise<any>;

async function withScim<T>(server: Server, run: (send: Request) => Promise<T>) {
    const scim = new ScimServer(new ScimServerConfig(), server.storage);
    new DirectorySync(server.makeController({ id: "sync" }), [scim]);
    const http = scim["_createServer"]();
    await new Promise<void>((resolve, reject) => {
        http.once("error", reject);
        http.listen(0, "127.0.0.1", resolve);
    });
    const { port } = http.address() as AddressInfo;

    const request: Request = async (token, method, path, status, body) => {
        const response = await fetch("http://127.0.0.1:" + port + "/" + orgId + "/" + path, {
            method,
            headers: { authorization: "Bearer " + token, "content-type": "application/scim+json" },
            body: body && JSON.stringify(body),
        });
        const text = await response.text();
        assert.equal(response.status, status, method + " " + path + " returned " + response.status + " " + text);
        return text ? JSON.parse(text) : undefined;
    };

    try {
        return await run(request);
    } finally {
        await new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve())));
    }
}

export function scimTests(db: ReturnType<typeof storageFixture>) {
    suite("SCIM", () => {
        let owner: Controller;
        let secretToken: string;

        beforeEach(async () => {
            await createSpace(db.server.storage);
            owner = db.server.makeController(await ownerContext(db.server));
            secretToken = (await owner.updateDirectorySettings(params)).secretToken;
        });

        test("a failed roster write rolls back the Space, links and revision and allows retry", async () => {
            const { storage } = db.server;
            const original = await owner.getOrg(orgId);
            await withScim(db.server, async (send) => {
                await withFailedSave(storage, "directorydata", () =>
                    send(secretToken, "POST", "Users", 500, userData(email))
                );
                const space = await owner.getOrg(orgId);
                assert.equal(space.revision, original.revision);
                assert.ok(!space.getMember({ email }));
                assert.equal(await getOptional(storage, DirectoryLinks, orgId), undefined);
                assert.equal(await getOptional(storage, DirectoryRevision, orgId), undefined);
                assert.equal((await send(secretToken, "GET", "Users", 200)).totalResults, 0);
                assert.equal((await owner.getDirectorySettings(orgId)).recentErrors[0].status, 500);
                await send(secretToken, "POST", "Users", 201, userData(email));
                assert.ok((await owner.getOrg(orgId)).getMember({ email })?.directoryManaged);
            });
        });

        test("an Okta-style profile without a formatted name can be created and replaced atomically", async () => {
            await withScim(db.server, async (send) => {
                const profile = {
                    userName: email,
                    name: { givenName: "Ada", familyName: "Silva" },
                    displayName: "Ada Silva",
                    emails: [{ primary: true, type: "work", value: email }],
                    active: true,
                };
                const user = await send(secretToken, "POST", "Users", 201, profile);
                const path = "Users/" + user.id;
                const replacement = {
                    ...profile,
                    displayName: "Ada Park",
                    name: { ...profile.name, familyName: "Park" },
                };
                await send("invalid", "PUT", path, 401, replacement);
                await withFailedSave(db.server.storage, "directorydata", () =>
                    send(secretToken, "PUT", path, 500, replacement)
                );
                assert.deepEqual(await send(secretToken, "GET", path, 200), user);
                assert.equal((await owner.getOrg(orgId)).getMember({ email })?.name, "Ada Silva");
                const updated = await send(secretToken, "PUT", path, 200, replacement);
                assert.equal(updated.id, user.id);
                assert.equal(updated.name.familyName, "Park");
                assert.equal((await owner.getOrg(orgId)).getMember({ email })?.name, "Ada Park");
            });
        });

        test("keeps concurrent directory writes and rejects stale Space edits", async () => {
            const stale = await owner.getOrg(orgId);
            await withScim(db.server, async (send) => {
                const users = [email, "second@example.test"];
                await Promise.all(users.map((userName) => send(secretToken, "POST", "Users", 201, userData(userName))));
                stale.name = "Outdated";
                await assert.rejects(owner.updateOrg(stale), { code: ErrorCode.OUTDATED_REVISION });
                const fresh = await owner.getOrg(orgId);
                assert.equal(fresh.name, "Team");
                for (const email of users) assert.ok(fresh.getMember({ email })?.directoryManaged);
                assert.equal((await send(secretToken, "GET", "Users", 200)).totalResults, 2);
                assert.equal((await owner.getAccount()).orgs[0].revision, fresh.revision);
            });
        });

        test("a concurrent Space edit either commits alongside SCIM or reports a revision conflict", async () => {
            const draft = await owner.getOrg(orgId);
            draft.name = "Renamed";
            await withScim(db.server, async (send) => {
                const [renamed] = await Promise.all([
                    owner.updateOrg(draft).then(
                        () => true,
                        (error) => {
                            assert.equal(error.code, ErrorCode.OUTDATED_REVISION);
                            return false;
                        }
                    ),
                    send(secretToken, "POST", "Users", 201, userData(email)),
                ]);
                const space = await owner.getOrg(orgId);
                assert.equal(space.name, renamed ? "Renamed" : "Team");
                assert.ok(space.getMember({ email })?.directoryManaged);
                const reader = db.server.makeController(await ownerContext(db.server));
                assert.equal((await reader.getAccount()).orgs[0].revision, space.revision);
            });
        });

        test("provisions group members, suspends access and revokes credentials before switching editions", async () => {
            const { server } = db;
            const { user, group, rotated } = await withScim(server, async (send) => {
                const user = await send(secretToken, "POST", "Users", 201, userData(email));
                const group = await send(secretToken, "POST", "Groups", 201, {
                    displayName: "Design",
                    members: [{ value: user.id }],
                });
                const space = await owner.getOrg(orgId);
                assert.equal(space.getMember({ email })?.status, OrgMemberStatus.Provisioned);
                assert.equal(space.getGroup("Design")?.members[0].email, email);
                const setActive = (value: boolean) =>
                    send(secretToken, "PATCH", "Users/" + user.id, 200, {
                        Operations: [{ op: "replace", path: "active", value }],
                    });
                await setActive(false);
                assert.ok((await owner.getOrg(orgId)).isSuspended({ email }));
                await setActive(true);
                assert.equal((await owner.getOrg(orgId)).getMember({ email })?.status, OrgMemberStatus.Provisioned);

                const rotated = (await owner.rotateDirectoryToken(orgId)).secretToken;
                await send(secretToken, "GET", "Users", 401);
                await send(rotated, "GET", "Users", 200);
                await assert.rejects(assertDirectorySyncDisabled(server.storage), /disable Directory Sync/);
                await owner.disableDirectorySync(orgId);
                await send(rotated, "GET", "Users", 400);
                return { user, group, rotated };
            });

            await assertDirectorySyncDisabled(server.storage);
            const community = await db.reopen("community");
            const local = new Controller(community, await ownerContext(community));
            const draft = await local.getOrg(orgId);
            assert.ok(!draft.getMember({ email })!.directoryManaged);
            assert.ok(!draft.getGroup("Design")!.directoryManaged);
            draft.name = "Updated";
            await local.updateOrg(draft);

            const enterprise = await db.reopen();
            const restored = enterprise.makeController(await ownerContext(enterprise));
            const { secretToken: reconnected } = await restored.updateDirectorySettings(params);
            const space = await restored.getOrg(orgId);
            assert.equal(space.name, "Updated");
            assert.ok(space.getMember({ email })?.directoryManaged);
            assert.ok(space.getGroup("Design")?.directoryManaged);
            assert.equal(space.getGroup("Design")?.id, draft.getGroup("Design")?.id);
            await withScim(enterprise, async (send) => {
                await send(rotated, "GET", "Users", 401);
                assert.equal((await send(reconnected, "GET", "Users", 200)).Resources[0].id, user.id);
                assert.equal((await send(reconnected, "GET", "Groups", 200)).Resources[0].id, group.id);
            });
        });
    });
}
