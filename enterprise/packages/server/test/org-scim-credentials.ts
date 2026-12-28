import { strict as assert } from "assert";
import { IncomingMessage, ServerResponse } from "http";
import { suite, test, beforeEach, afterEach } from "mocha";
import { Account } from "@padloc/core/src/account";
import { AuthInfo, ListParams } from "@padloc/core/src/api";
import { Auth } from "@padloc/core/src/auth";
import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { ErrorCode } from "@padloc/core/src/error";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Server } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { Request } from "@padloc/core/src/transport";
import { DirectoryConfig, migrateDirectories, ScimDirectory } from "@padloc/server/src/directory";
import { init } from "@padloc/server/src/runtime";
import { EnterpriseConfig } from "../src/config";
import { EnterpriseExtension } from "../src/services";
import { ScimServer, ScimServerConfig } from "../src/scim";

suite("Organization SCIM credentials", () => {
    const previousPlatform = getPlatform();
    const secret = bytesToBase64(new Uint8Array(16).fill(1));
    const url = "https://legacy.example.test/org";
    const users = [{ id: "original-user", externalId: "private-id", userName: "person@example.test" }];
    const groups = [{ id: "original-group", displayName: "Team", members: [{ value: users[0].id }] }];
    const params = new UpdateDirectorySettingsParams({ orgId: "org" });
    let server: Server;
    let org: Org;
    let policy: OrgProvisioning;

    beforeEach(async () => {
        const config = new EnterpriseConfig().fromEnv({ PL_DIRECTORY_SCIM_URL: "https://directory.example.test" });
        config.server.admins = ["operator@example.test"];
        config.data.backend = "memory";
        config.attachments.backend = "memory";
        server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        org = Object.assign(new Org(), { id: "org", revision: "original" });
        for (const [id, role] of [
            ["owner", OrgRole.Owner],
            ["admin", OrgRole.Admin],
            ["member", OrgRole.Member],
            ["suspended", OrgRole.Admin],
        ] as const) {
            const email = id + "@example.test";
            org.members.push(
                new OrgMember({
                    accountId: id,
                    email,
                    role,
                    status: id === "suspended" ? OrgMemberStatus.Suspended : OrgMemberStatus.Active,
                })
            );
            await server.storage.save(Object.assign(new Account(), { id, email }));
        }
        await server.storage.save(
            Object.assign(org, {
                directory: {
                    syncProvider: "scim",
                    syncMembers: true,
                    syncGroups: false,
                    scim: { secret, secretToken: secret, url },
                },
            })
        );
        policy = new OrgProvisioning({
            orgId: org.id,
            owner: org.owner,
            metaData: { scim: { users, groups }, other: "preserved" },
        });
        await server.storage.save(policy);
    });

    afterEach(() => setPlatform(previousPlatform));

    function controller(id = "owner") {
        return server.makeController({
            id: "request",
            account: Object.assign(new Account(), { id, email: id + "@example.test" }),
            auth: new Auth(),
            session: Object.assign(new Session(), { asAdmin: id === "operator" }),
            provisioning: new Provisioning({ orgs: [policy] }),
        });
    }

    async function readUsers(token: string) {
        const req = { url: "/org/Users", headers: { authorization: "Bearer " + token } };
        let body = "";
        const res = {
            statusCode: 0,
            setHeader() {},
            end(data: string) {
                body = data;
            },
        };
        const scim = new ScimServer(new ScimServerConfig(), server.storage);
        await scim["_handleScimGet"](req as IncomingMessage, res as unknown as ServerResponse);
        return { status: res.statusCode, users: JSON.parse(body).Resources };
    }

    test("filters legacy rosters from responses and cached auth info without mutating storage", async () => {
        for (const id of ["owner", "admin", "member", "suspended"]) {
            const api = controller(id);
            const info = await api.getAuthInfo();
            assert.deepEqual(info.provisioning.orgs[0].metaData, { other: "preserved" });
            assert.ok(!info.toJSON().includes("private-id"));
            assert.equal((await api.getOrg(org.id)).toRaw().directory, undefined);
        }
        const cached = new AuthInfo({ provisioning: new Provisioning({ orgs: [policy] }) });
        assert.ok(!new AuthInfo().fromRaw(cached.toRaw()).toJSON().includes("private-id"));
        assert.deepEqual((await server.storage.get(OrgProvisioning, org.id)).metaData.scim, { users, groups });
        const list = await controller("operator").listOrgs(new ListParams());
        assert.equal(list.items.length, 1);
        assert.equal(list.items[0].toRaw().directory, undefined);
    });

    test("migrates existing tokens, endpoints, preferences, IDs and memberships without changing the org revision", async () => {
        await migrateDirectories(server.storage);
        await migrateDirectories(server.storage);
        const api = controller();
        const settings = await api.getDirectorySettings(org.id);
        assert.equal(settings.secretToken, secret);
        assert.equal(settings.url, url);
        assert.equal(settings.syncMembers, true);
        assert.equal(settings.syncGroups, false);
        assert.deepEqual(await readUsers(secret), { status: 200, users });
        assert.deepEqual((await server.storage.get(ScimDirectory, org.id)).groups, groups);
        assert.deepEqual((await server.storage.get(OrgProvisioning, org.id)).metaData, { other: "preserved" });
        assert.equal((await api.getOrg(org.id)).revision, "original");
        const updated = await api.process(
            Object.assign(new Request(), {
                method: "updateOrg",
                params: [{ ...org.toRaw(), directory: { syncProvider: "none" } }],
            })
        );
        assert.equal(updated.directory, undefined);
        assert.equal((await api.getDirectorySettings(org.id)).secretToken, secret);
    });

    test("resumes a partial migration without overwriting newer credentials or directory data", async () => {
        const settings = await controller().updateDirectorySettings(params);
        await server.storage.save(new ScimDirectory(org.id, [{ id: "newer" }]));
        await migrateDirectories(server.storage);
        assert.equal((await controller().getDirectorySettings(org.id)).secretToken, settings.secretToken);
        assert.deepEqual((await server.storage.get(ScimDirectory, org.id)).users, [{ id: "newer" }]);
        assert.deepEqual((await server.storage.get(OrgProvisioning, org.id)).metaData, { other: "preserved" });
    });

    test("only the active owner can manage sync, including after suspension", async () => {
        await migrateDirectories(server.storage);
        for (const id of ["admin", "member", "suspended", "operator", "outsider", "owner"]) {
            if (id === "owner") {
                const stored = await server.storage.get(Org, org.id);
                stored.members[0].status = OrgMemberStatus.Suspended;
                await server.storage.save(stored);
            }
            const api = controller(id);
            const denied = { code: ErrorCode.INSUFFICIENT_PERMISSIONS };
            await assert.rejects(api.getDirectorySettings(org.id), denied);
            await assert.rejects(api.updateDirectorySettings(params), denied);
            await assert.rejects(api.rotateDirectoryToken(org.id), denied);
            await assert.rejects(api.disableDirectorySync(org.id), denied);
        }
        assert.equal((await readUsers(secret)).status, 200);
    });

    test("updates preferences, rotates and revokes independently of org edits, keeping the roster", async () => {
        await migrateDirectories(server.storage);
        const api = controller();
        const updated = await api.process(
            Object.assign(new Request(), {
                method: "updateDirectorySettings",
                params: [{ ...params.toRaw(), secretToken: "supplied", url: "untrusted", syncMembers: false }],
            })
        );
        assert.equal(updated.secretToken, secret);
        assert.equal(updated.url, url);
        assert.equal(updated.syncMembers, false);
        const rotated = await api.rotateDirectoryToken(org.id);
        assert.notEqual(rotated.secretToken, secret);
        assert.equal((await readUsers(secret)).status, 401);
        assert.equal((await readUsers(rotated.secretToken)).status, 200);
        await api.disableDirectorySync(org.id);
        assert.equal((await readUsers(rotated.secretToken)).status, 400);
        assert.equal((await api.getDirectorySettings(org.id)).enabled, false);
        await assert.rejects(api.rotateDirectoryToken(org.id), { code: ErrorCode.NOT_FOUND });
        const enabled = await api.updateDirectorySettings(params);
        assert.notEqual(enabled.secretToken, rotated.secretToken);
        assert.equal((await readUsers(rotated.secretToken)).status, 401);
        assert.deepEqual(await readUsers(enabled.secretToken), { status: 200, users });
        assert.equal((await api.getOrg(org.id)).revision, "original");
    });

    test("disabled provisioning blocks activation and rotation but permits revocation", async () => {
        await migrateDirectories(server.storage);
        policy.features.directorySync.disabled = true;
        const api = controller();
        await assert.rejects(api.rotateDirectoryToken(org.id), { code: ErrorCode.PROVISIONING_NOT_ALLOWED });
        await api.disableDirectorySync(org.id);
        await assert.rejects(api.updateDirectorySettings(params), { code: ErrorCode.PROVISIONING_NOT_ALLOWED });
    });

    test("deleting a Space removes both records", async () => {
        await migrateDirectories(server.storage);
        await controller().deleteOrg(org.id);
        await assert.rejects(server.storage.get(DirectoryConfig, org.id), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(server.storage.get(ScimDirectory, org.id), { code: ErrorCode.NOT_FOUND });
    });
});
