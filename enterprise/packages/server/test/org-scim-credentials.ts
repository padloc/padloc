import { strict as assert } from "assert";
import { Readable } from "stream";
import { IncomingMessage, ServerResponse } from "http";
import { suite, test, beforeEach, afterEach } from "mocha";
import { Account } from "@padloc/core/src/account";
import { AuthInfo, ListParams } from "@padloc/core/src/api";
import { Auth } from "@padloc/core/src/auth";
import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { ErrorCode } from "@padloc/core/src/error";
import { Group, Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Server } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { Request } from "@padloc/core/src/transport";
import { DirectoryActivity, DirectoryLinks } from "../src/directory/store";
import { ScimConfig, ScimDirectory } from "../src/directory/scim/data";
import { MigratingScimDirectory } from "@padloc/server/src/directory-migration";
import { DatabaseMigration } from "@padloc/server/src/migrations";
import { migrateSpaces } from "@padloc/server/src/space-migration";
import { init } from "@padloc/server/src/runtime";
import { DirectoryConflict, DirectorySync } from "../src/directory/sync";
import { finishDirectoryMigration } from "../src/directory/scim/migration";
import { EnterpriseConfig } from "../src/config";
import { EnterpriseExtension } from "../src/services";
import { ScimServer, ScimServerConfig } from "../src/directory/scim/server";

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
                    updated: new Date(),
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
        await migrateSpaces(server.storage);
        await migrateSpaces(server.storage);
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
        await migrateSpaces(server.storage);
        assert.equal((await controller().getDirectorySettings(org.id)).secretToken, settings.secretToken);
        assert.deepEqual((await server.storage.get(ScimDirectory, org.id)).users, [{ id: "newer" }]);
        assert.deepEqual((await server.storage.get(OrgProvisioning, org.id)).metaData, { other: "preserved" });
    });

    test("resumes a released roster import with the same local IDs and pending suspensions", async () => {
        org.groups.push(new Group({ name: "Team" }));
        await server.storage.save(org);
        policy.metaData.scim = {
            users: [{ id: "original-user", userName: "member@example.test", active: false }],
            groups,
        };
        await server.storage.save(policy);
        const save = server.storage.save.bind(server.storage);
        server.storage.save = async (value) => {
            if (value.kind === "directorylinks") throw new Error("interrupted");
            await save(value);
        };
        await assert.rejects(migrateSpaces(server.storage), /interrupted/);
        server.storage.save = save;
        const partial = await server.storage.get(Org, org.id);
        const memberId = partial.getMember({ accountId: "member" })?.id;
        const groupId = partial.getGroup("Team")?.id;
        assert.ok(memberId && groupId);

        await migrateSpaces(server.storage);
        await finishDirectoryMigration(server.storage);
        const links = await server.storage.get(DirectoryLinks, org.id);
        assert.equal(links.users[0].memberId, memberId);
        assert.equal(links.groups[0].groupId, groupId);
        assert.ok((await controller().getOrg(org.id)).getMember({ accountId: "member" })?.directorySuspended);
    });

    test("an Enterprise upgrade without a provider applies pending suspensions before disconnect", async () => {
        policy.metaData.scim = {
            users: [{ id: "original-user", userName: "member@example.test", active: false }],
            groups: [],
        };
        await server.storage.save(policy);
        const config = new EnterpriseConfig().fromEnv({ PL_DIRECTORY_PROVIDERS: "" });
        const services = await new EnterpriseExtension(config).initialize(server.storage, { dryRun: false });
        assert.deepEqual(await server.storage.list(DatabaseMigration), [], "dry runs must not mark migrations");
        await migrateSpaces(server.storage);
        assert.deepEqual((await server.storage.list(DatabaseMigration)).map((m) => m.id).sort(), [
            "directory-rosters-v1",
            "directory-settings-v1",
            "member-and-group-ids",
        ]);
        await services.onServerCreated!(server);
        await server.storage.get(DatabaseMigration, "directory-deactivations-v1");
        const offline = services.createController!(server, controller().context);
        assert.ok((await offline.getOrg(org.id)).getMember({ accountId: "member" })?.directorySuspended);
        await offline.disableDirectorySync(org.id);
        const member = (await offline.getOrg(org.id)).getMember({ accountId: "member" })!;
        assert.equal(member.status, OrgMemberStatus.Suspended);
        assert.ok(!member.directoryManaged);
    });

    test("only the active owner can manage sync, including after suspension", async () => {
        await migrateSpaces(server.storage);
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

    test("an upgrade suspends inactive linked members once and keeps an active owner", async () => {
        policy.metaData.scim = {
            users: ["member", "owner"].map((id) => ({ id, userName: id + "@example.test", active: false })),
            groups: [],
        };
        await server.storage.save(policy);
        await migrateSpaces(server.storage);
        assert.equal((await server.storage.get(MigratingScimDirectory, org.id)).pendingDeactivations, true);
        assert.ok(!("pendingDeactivations" in (await server.storage.get(ScimDirectory, org.id))));
        await finishDirectoryMigration(server.storage);
        assert.equal((await server.storage.get(MigratingScimDirectory, org.id)).pendingDeactivations, undefined);
        const api = controller();
        const migrated = await api.getOrg(org.id);
        assert.ok(migrated.getMember({ accountId: "member" })?.directorySuspended);
        assert.equal(migrated.getMember({ accountId: "owner" })?.status, OrgMemberStatus.Active);
        const settings = await api.getDirectorySettings(org.id);
        assert.equal(settings.connectionId, "scim:org");
        assert.equal(settings.secretToken, secret);
        assert.equal(settings.recentErrors.length, 1);
        const list = server.storage.list.bind(server.storage);
        server.storage.list = async () => {
            throw new Error("unexpected migration scan");
        };
        await migrateSpaces(server.storage);
        await finishDirectoryMigration(server.storage);
        server.storage.list = list;
        assert.equal((await api.getOrg(org.id)).revision, migrated.revision);
        assert.equal((await api.getDirectorySettings(org.id)).recentErrors.length, 1);
    });

    test("updates preferences, rotates and revokes independently of org edits, keeping the roster", async () => {
        await migrateSpaces(server.storage);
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
        const beforeRotation = (await api.getOrg(org.id)).revision;
        const rotated = await api.rotateDirectoryToken(org.id);
        assert.equal((await api.getOrg(org.id)).revision, beforeRotation);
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
        const restored = await api.getOrg(org.id);
        assert.notEqual(restored.revision, beforeRotation);
        assert.ok(restored.getMember({ email: users[0].userName })?.directoryManaged);
        assert.equal(restored.getGroup(groups[0].displayName)?.members[0].email, users[0].userName);
    });

    test("disabled provisioning blocks activation and rotation but permits revocation", async () => {
        await migrateSpaces(server.storage);
        policy.features.directorySync.disabled = true;
        const api = controller();
        await assert.rejects(api.rotateDirectoryToken(org.id), { code: ErrorCode.PROVISIONING_NOT_ALLOWED });
        await api.disableDirectorySync(org.id);
        await assert.rejects(api.updateDirectorySettings(params), { code: ErrorCode.PROVISIONING_NOT_ALLOWED });
    });

    async function managedSpace() {
        org.members.push(
            new OrgMember({ email: users[0].userName, name: "Person", status: OrgMemberStatus.Provisioned })
        );
        org.groups.push(
            new Group({ name: "Team", members: [{ email: users[0].userName }] }),
            new Group({ name: "Local" })
        );
        await server.storage.save(org);
        await migrateSpaces(server.storage);
        await controller().updateDirectorySettings(params);
        return new DirectorySync(server.makeController({ id: "scim" }));
    }

    test("migrates only matching entries and exposes flags without provider identities", async () => {
        await managedSpace();
        for (const id of ["owner", "admin", "member"]) {
            const result = await controller(id).getOrg(org.id);
            assert.ok(result.getGroup("Team")!.directoryManaged);
            assert.ok(result.getMember({ email: users[0].userName })!.directoryManaged);
            assert.ok(!result.getGroup("Local")!.directoryManaged);
            assert.ok(!result.members[0].directoryManaged);
            assert.doesNotMatch(result.toJSON(), /original-user|original-group|private-id/);
        }
        const stored = await server.storage.get(Org, org.id);
        assert.ok(!stored.toJSON().includes("directoryManaged"));
    });

    test("legacy and current clients cannot modify directory membership or identity", async () => {
        await managedSpace();
        const api = controller();
        const denied = { code: ErrorCode.INSUFFICIENT_PERMISSIONS };
        const edits: ((o: Org) => void)[] = [
            (o) => o.groups.splice(0, 1),
            (o) => (o.groups[0].name = "Renamed"),
            (o) => (o.groups[0].members = []),
            (o) => o.groups[0].members.push({ email: o.members[0].email }),
            (o) => (o.groups[0].members[0].email = o.members[0].email),
            (o) => o.members.pop(),
            (o) => (o.members[o.members.length - 1].name = "Other"),
            (o) => (o.members[o.members.length - 1].email = "other@example.test"),
            (o) => (o.members[o.members.length - 1].accountId = "other"),
        ];
        for (const edit of edits) {
            const draft = new Org().fromJSON((await api.getOrg(org.id)).toJSON());
            for (const m of draft.members) delete m.directoryManaged;
            for (const g of draft.groups) g.directoryManaged = false;
            edit(draft);
            await assert.rejects(api.updateOrg(draft), denied, edit.toString());
        }
        const admin = controller("admin");
        const draft = await admin.getOrg(org.id);
        draft.groups[0].members = [];
        await assert.rejects(admin.updateOrg(draft), denied);
    });

    test("local groups, roles, suspension and vault assignments remain editable", async () => {
        const sync = await managedSpace();
        const api = controller();
        await sync.userCreated(
            { id: "active", email: "member@example.test", name: "From directory", active: true },
            org.id
        );
        const draft = new Org().fromJSON((await api.getOrg(org.id)).toJSON());
        const member = draft.getMember({ email: "member@example.test" })!;
        member.role = OrgRole.Admin;
        member.status = OrgMemberStatus.Suspended;
        member.vaults.push({ id: "vault", readonly: true });
        draft.groups[0].vaults.push({ id: "vault", readonly: false });
        draft.groups[1].members.push({ email: member.email, accountId: member.accountId });
        draft.groups[1].directoryManaged = true;
        const saved = await api.updateOrg(draft);
        const updated = saved.getMember(member)!;
        assert.ok(updated.directoryManaged);
        assert.equal(updated.name, "From directory");
        assert.equal(updated.role, OrgRole.Admin);
        assert.equal(updated.status, OrgMemberStatus.Suspended);
        assert.deepEqual(updated.vaults, member.vaults);
        assert.deepEqual(saved.groups[0].vaults, draft.groups[0].vaults);
        assert.equal(saved.groups[1].members[0].email, member.email);
        assert.ok(!saved.groups[1].directoryManaged);
        assert.ok(!(await server.storage.get(Org, org.id)).toJSON().includes("directoryManaged"));
        await sync.userUpdated({ id: "active", email: member.email, name: "New name", active: true }, org.id);
        const renamed = (await api.getOrg(org.id)).getMember(member)!;
        assert.equal(renamed.name, "New name");
        assert.equal(renamed.updated.getTime(), updated.updated.getTime());
    });

    test("directory removal unlinks the right account and clears local group memberships", async () => {
        const sync = await managedSpace();
        const api = controller();
        const user = { id: "linked", email: "member@example.test", name: "Linked", active: true };
        await sync.userCreated(user, org.id);
        const draft = await api.getOrg(org.id);
        draft.getGroup("Local")!.members = [{ email: user.email, accountId: "member" }];
        await api.updateOrg(draft);
        await sync.userDeleted({ ...user, id: "unrelated" }, org.id);
        assert.ok((await api.getOrg(org.id)).getMember(user)?.directoryManaged);
        await sync.userDeleted(user, org.id);
        const result = await api.getOrg(org.id);
        assert.ok(!result.getMember(user));
        assert.deepEqual(result.getGroup("Local")!.members, []);
        assert.ok(!(await server.storage.get(Account, "member")).orgs.some((o) => o.id === org.id));
    });

    test("stable provider IDs follow renames without claiming a local group", async () => {
        const sync = await managedSpace();
        const team = { id: groups[0].id, name: "Renamed", members: [] };
        await assert.rejects(sync.groupCreated({ ...team, id: "another", name: "Local" }, org.id), DirectoryConflict);
        await assert.rejects(sync.groupUpdated({ ...team, name: "Local" }, org.id), DirectoryConflict);
        await sync.groupUpdated(team, org.id);
        const updated = await controller().getOrg(org.id);
        assert.ok(updated.getGroup("Renamed")!.directoryManaged);
        assert.ok(!updated.getGroup("Team"));
        assert.ok(!updated.getGroup("Local")!.directoryManaged);
        await sync.groupDeleted({ ...team, name: "Local" }, org.id);
        const result = await controller().getOrg(org.id);
        assert.deepEqual(
            result.groups.map((g) => g.name),
            ["Local"]
        );
    });

    async function groupRequests() {
        const sync = await managedSpace();
        const scim = new ScimServer(new ScimServerConfig(), server.storage);
        scim.subscribe(sync);
        return async function send(method: string, path: string, body: unknown, token = secret) {
            const request = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
            request.method = method;
            request.url = "/org/Groups" + path;
            request.headers = { authorization: "Bearer " + token };
            const response = { statusCode: 0, setHeader() {}, end() {} };
            await scim["_handleScimRequest"](request, response as unknown as ServerResponse);
            return response.statusCode;
        };
    }

    test("only committed writes advance directory activity and only owners see its history", async () => {
        const send = await groupRequests();
        const api = controller();
        const settings = async () =>
            new DirectorySettings().fromJSON((await api.getDirectorySettings(org.id)).toJSON());
        assert.equal((await settings()).lastUpdate, "");
        assert.equal(await send("POST", "", { displayName: "Local" }, "wrong"), 401);
        assert.equal((await readUsers(secret)).status, 200);
        assert.deepEqual((await settings()).recentErrors, []);
        assert.equal((await settings()).lastUpdate, "");
        assert.equal(await send("POST", "", { displayName: "Design" }), 201);
        const first = (await settings()).lastUpdate;
        assert.ok(Number.isFinite(Date.parse(first)));
        assert.equal(await send("POST", "", { displayName: "Local", externalId: "private-name" }), 409);
        const activity = await settings();
        assert.equal(activity.lastUpdate, first);
        assert.equal(activity.recentErrors.length, 1);
        const [failure] = activity.recentErrors;
        assert.equal(failure.operation, "POST /Groups");
        assert.ok(Number.isFinite(Date.parse(failure.time)));
        assert.equal(failure.status, 409);
        assert.match(failure.detail, /conflict/);
        assert.ok(!JSON.stringify(failure).includes(secret));
        assert.doesNotMatch(JSON.stringify(failure), /Local|private-name/);
        assert.doesNotMatch((await controller("admin").getOrg(org.id)).toJSON(), /recentErrors|lastUpdate|conflicts/);
        await assert.rejects(controller("admin").getDirectorySettings(org.id), {
            code: ErrorCode.INSUFFICIENT_PERMISSIONS,
        });
        const rotated = await api.rotateDirectoryToken(org.id);
        assert.equal(rotated.lastUpdate, first);
        assert.deepEqual(rotated.recentErrors, activity.recentErrors);
    });

    test("keeps the five latest SCIM errors after recovery without recording private request fields", async () => {
        const send = await groupRequests();
        const writes = Array.from({ length: 5 }, () => send("POST", "", { externalId: "private-value" }));
        assert.deepEqual(await Promise.all(writes), [400, 400, 400, 400, 400]);
        assert.equal(await send("DELETE", "/private-value", {}), 404);
        assert.equal(await send("POST", "", { displayName: "Design" }), 201);
        const { recentErrors, lastUpdate } = await controller().getDirectorySettings(org.id);
        assert.ok(lastUpdate);
        assert.deepEqual(
            recentErrors.map((error) => error.status),
            [404, 400, 400, 400, 400]
        );
        assert.doesNotMatch(JSON.stringify(recentErrors), /private-value/);
    });

    test("SCIM membership changes persist and rejected name collisions leave both records intact", async () => {
        const send = await groupRequests();
        assert.equal(await send("POST", "", { displayName: "Local" }), 409);
        assert.equal(await send("POST", "", { displayName: "Design", members: groups[0].members }), 201);
        const getGroups = async () =>
            (await server.storage.get(ScimDirectory<unknown, (typeof groups)[number]>, org.id)).groups;
        const created = (await getGroups())[1];
        const patch = (op: string, path: string, value: unknown) =>
            send("PATCH", "/" + created.id, { Operations: [{ op, path, value }] });
        assert.equal(await patch("replace", "displayName", "Local"), 409);
        assert.deepEqual(
            (await getGroups()).map((g) => g.displayName),
            ["Team", "Design"]
        );
        const design = (await controller().getOrg(org.id)).getGroup("Design")!;
        assert.ok(design.directoryManaged);
        assert.equal(design.members[0].email, users[0].userName);
        assert.equal(await patch("remove", "members", groups[0].members), 200);
        assert.equal(await patch("replace", "displayName", "Studio"), 200);
        const updated = await controller().getOrg(org.id);
        assert.ok(!updated.getGroup("Design"));
        assert.ok(updated.getGroup("Studio")!.directoryManaged);
        assert.deepEqual(updated.getGroup("Studio")!.members, []);
        assert.ok(!updated.getGroup("Local")!.directoryManaged);
    });

    test("reconnecting reapplies directory membership without resetting local grants or groups", async () => {
        await managedSpace();
        const api = controller();
        await api.disableDirectorySync(org.id);
        const draft = await api.getOrg(org.id);
        draft.groups[0].members = [{ email: draft.members[0].email }];
        draft.groups[0].vaults = [{ id: "shared", readonly: true }];
        draft.groups[1].members = [{ email: draft.members[0].email }];
        await api.updateOrg(draft);
        await api.updateDirectorySettings(params);
        const restored = await api.getOrg(org.id);
        assert.ok(restored.groups[0].directoryManaged);
        assert.deepEqual(
            restored.groups[0].members.map((m) => m.email),
            [users[0].userName]
        );
        assert.deepEqual(restored.groups[0].vaults, draft.groups[0].vaults);
        assert.deepEqual(restored.groups[1].members, draft.groups[1].members);
    });

    test("sync preferences unlock individual scopes and revocation permits local replacement", async () => {
        await managedSpace();
        const api = controller();
        await api.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId: org.id, syncGroups: false }));
        const draft = new Org().fromJSON((await api.getOrg(org.id)).toJSON());
        assert.ok(!draft.groups[0].directoryManaged);
        assert.ok(draft.getMember({ email: users[0].userName })!.directoryManaged);
        draft.groups[0].members = [];
        await api.updateOrg(draft);
        await api.disableDirectorySync(org.id);
        const unlocked = await api.getOrg(org.id);
        assert.ok(!unlocked.members.some((m) => m.directoryManaged));
        unlocked.groups.splice(0, 1);
        unlocked.members.pop();
        const next = await api.updateOrg(unlocked);
        next.groups.push(new Group({ name: "Team" }));
        await api.updateOrg(next);
        await api.updateDirectorySettings(params);
        assert.ok(!(await api.getOrg(org.id)).getGroup("Team")!.directoryManaged);
    });

    test("deleting a Space removes directory settings, roster and links", async () => {
        await migrateSpaces(server.storage);
        await server.storage.save(new DirectoryActivity(org.id));
        await controller().deleteOrg(org.id);
        await assert.rejects(server.storage.get(DirectoryActivity, org.id), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(server.storage.get(ScimConfig, org.id), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(server.storage.get(DirectoryLinks, org.id), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(server.storage.get(ScimDirectory, org.id), { code: ErrorCode.NOT_FOUND });
    });
});
