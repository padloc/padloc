import { strict as assert } from "assert";
import { Readable } from "stream";
import { IncomingMessage, ServerResponse } from "http";
import { suite, test, afterEach } from "mocha";
import { Account } from "@padloc/core/src/account";
import { Invite } from "@padloc/core/src/invite";
import { Vault } from "@padloc/core/src/vault";
import { ErrorCode } from "@padloc/core/src/error";
import { Auth } from "@padloc/core/src/auth";
import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { Group, Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { AccountProvisioning, OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Session } from "@padloc/core/src/session";
import { getOptional } from "@padloc/core/src/storage";
import { getIdFromEmail } from "@padloc/core/src/util";
import { Controller, Server } from "@padloc/core/src/server";
import { assertDirectorySyncDisabled } from "@padloc/server/src/directory";
import { DirectoryLinks, DirectoryRevision } from "../src/directory/store";
import { ScimConfig, ScimDirectory } from "../src/directory/scim/data";
import { init } from "@padloc/server/src/runtime";
import { EnterpriseConfig } from "../src/config";
import { EnterpriseExtension } from "../src/services";
import { ScimServer, ScimServerConfig } from "../src/directory/scim/server";
import { DirectorySync } from "../src/directory/sync";
import { DirectoryProvisioner } from "../src/provisioning/directory";

suite("Directory writes", () => {
    const platform = getPlatform();
    afterEach(() => setPlatform(platform));
    const email = "member@example.test";
    const user = { userName: email, active: true, name: { formatted: "Member" } };
    const active = (value: unknown) => ({ Operations: [{ op: "replace", path: "active", value }] });
    async function setup(trusted = false) {
        const config = new EnterpriseConfig().fromEnv({
            PL_PROVISIONING_BACKEND: trusted ? "directory" : "basic",
            PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS: "org",
        });
        config.data.backend = "memory";
        config.attachments.backend = "memory";
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const { storage } = server;
        const scim = trusted
            ? ((server.provisioner as DirectoryProvisioner).providers[0] as ScimServer)
            : new ScimServer(new ScimServerConfig(), storage);
        const sync = new DirectorySync(server.makeController({ id: "test" }), trusted ? [] : [scim]);
        const org = Object.assign(new Org(), { id: "org" });
        for (const [id, role] of [
            ["owner", OrgRole.Owner],
            ["member", OrgRole.Member],
        ] as const) {
            const member = new OrgMember({
                role,
                accountId: id,
                email: id + "@example.test",
                updated: new Date(),
                status: OrgMemberStatus.Active,
            });
            member.vaults = [{ id: "vault", readonly: false }];
            org.members.push(member);
            await storage.save(Object.assign(new Account(), { id, email: member.email, orgs: [org.info] }));
        }
        await storage.save(org);
        const policy = new OrgProvisioning({ orgId: "org" });
        await storage.save(policy);
        const owner = server.makeController({
            id: "owner",
            account: await storage.get(Account, "owner"),
            auth: new Auth(),
            session: new Session(),
            provisioning: new Provisioning({ orgs: [policy] }),
        });
        const configure = (syncMembers = true, syncGroups = true) =>
            owner.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId: "org", syncMembers, syncGroups }));
        const settings = await configure();
        async function send(method: string, path: string, body?: object) {
            const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []) as IncomingMessage;
            request.method = method;
            request.url = "/org/" + path;
            request.headers = { authorization: "Bearer " + settings.secretToken };
            let data: any;
            const response = {
                statusCode: 0,
                setHeader() {},
                end(s?: string) {
                    if (s) data = JSON.parse(s);
                },
            };
            await scim["_handleScimRequest"](request, response as unknown as ServerResponse);
            return { status: response.statusCode, data };
        }
        const read = () => owner.getOrg("org");
        const roster = () => storage.get(ScimDirectory<any, any>, "org");
        return { send, storage, read, roster, owner, configure, sync, scim, settings, server };
    }

    // Keep the database and session, but resolve capabilities and policy on the new server.
    async function withoutProvider({ server, context }: Controller) {
        const config = new EnterpriseConfig().fromEnv({ PL_DIRECTORY_PROVIDERS: "" });
        const services = await new EnterpriseExtension(config).initialize(server.storage, { dryRun: true });
        const offline = new Server(
            config.server,
            server.storage,
            server.messenger,
            server.logger,
            services.authServers,
            server.attachmentStorage,
            services.provisioner,
            server.geoip,
            services.changeLogger,
            services.requestLogger,
            { createController: services.createController },
            undefined,
            services.capabilities
        );
        const { email, id: accountId } = context.account!;
        return offline.makeController({
            ...context,
            provisioning: await offline.getProvisioning({ email, accountId }, context.session),
        });
    }

    test("SCIM names follow the supplied profile, including when a roster is replayed", async () => {
        const { send, read, configure } = await setup();
        const name = { givenName: "Ada", familyName: "Lovelace" };
        const created = await send("POST", "Users", { userName: email, name, displayName: "Ada L." });
        assert.equal(created.status, 201);
        assert.equal((await read()).getMember({ email })!.name, "Ada L.");
        const path = "Users/" + created.data.id;
        const replace = async (attribute: string, value: string) => {
            const body = { Operations: [{ op: "replace", path: attribute, value }] };
            assert.equal((await send("PATCH", path, body)).status, 200);
        };
        await replace("displayName", "   ");
        assert.equal((await read()).getMember({ email })!.name, "Ada Lovelace");
        await replace("name.givenName", "Augusta");
        assert.equal((await read()).getMember({ email })!.name, "Augusta Lovelace");
        await replace("name.formatted", "Countess");
        assert.equal((await read()).getMember({ email })!.name, "Countess");

        await configure(false, false);
        const other = "new@example.test";
        assert.equal(
            (await send("POST", "Users", { userName: other, name: { ...name, formatted: null } })).status,
            201
        );
        await configure();
        assert.equal((await read()).getMember({ email: other })!.name, "Ada Lovelace");
    });

    test("a profile with no name uses the email for a new member and keeps an existing member's name", async () => {
        const { send, read } = await setup();
        const other = "new@example.test";
        assert.equal((await send("POST", "Users", { userName: other })).status, 201);
        assert.equal((await read()).getMember({ email: other })!.name, other);

        const { data } = await send("POST", "Users", { ...user, displayName: "Alternative" });
        assert.equal((await read()).getMember({ email })!.name, user.name.formatted);
        assert.equal((await send("PUT", "Users/" + data.id, { userName: email })).status, 200);
        assert.equal((await read()).getMember({ email })!.name, user.name.formatted);
    });

    test("user PUT replaces profile fields but preserves identity, access state and server metadata", async () => {
        const { send, read, owner, roster } = await setup();
        const { data } = await send("POST", "Users", { ...user, active: false, externalId: "old" });
        const path = "Users/" + data.id;
        const memberId = (await read()).getMember({ email })!.id;
        const replacement = {
            userName: email,
            displayName: "Updated",
            id: "discard",
            schemas: ["discard"],
            meta: { created: "discard", location: "discard" },
            password: "discard",
            groups: [{ value: "discard" }],
        };
        const updated = await send("PUT", path, replacement);
        assert.equal(updated.status, 200);
        assert.deepEqual(updated.data, {
            userName: email,
            displayName: "Updated",
            active: false,
            id: data.id,
            schemas: data.schemas,
            meta: { ...data.meta, lastModified: updated.data.meta.lastModified },
        });
        assert.deepEqual((await send("GET", path)).data, updated.data);
        assert.ok(!(await roster()).toJSON().includes("discard"));
        const org = await read();
        const member = org.getMember({ email })!;
        assert.equal(member.id, memberId);
        assert.equal(member.name, "Updated");
        assert.ok(org.isSuspended({ email }));
        assert.deepEqual((await send("PUT", path, replacement)).data, updated.data);
        assert.equal((await read()).revision, org.revision);
        const activity = await owner.getDirectorySettings("org");
        assert.equal(activity.lastOperation, "user.update");
        assert.equal(activity.lastOutcome, "unchanged");
        assert.equal((await send("PUT", path, user)).status, 200);
        assert.ok((await read()).canWrite({ id: "vault" }, { email }));
    });

    test("user PUT rejects missing resources, invalid profiles and email changes without changing the roster", async () => {
        const { send, read, owner } = await setup();
        const { data } = await send("POST", "Users", user);
        const path = "Users/" + data.id;
        const revision = (await read()).revision;
        assert.equal((await send("PUT", "Users", user)).status, 400);
        assert.equal((await send("PUT", "Users/unknown", user)).status, 404);
        for (const body of [
            { displayName: "Missing email" },
            { ...user, name: { formatted: 42 } },
            { ...user, active: "false" },
            { ...user, emails: [{ value: "other@example.test" }] },
        ]) {
            assert.equal((await send("PUT", path, body)).status, 400);
        }
        assert.deepEqual((await send("GET", "Users")).data.Resources, [data]);
        assert.equal((await read()).revision, revision);
        assert.equal((await owner.getDirectorySettings("org")).recentErrors[0].operation, "PUT /Users");
    });

    test("deactivation suspends Space access, reactivation only restores directory suspensions", async () => {
        const { send, read, owner } = await setup();
        const { data } = await send("POST", "Users", user);
        const path = "Users/" + data.id;
        assert.equal((await send("PATCH", path, active("false"))).status, 400);
        assert.equal((await send("PATCH", path, active(false))).status, 200);
        const draft = await read();
        assert.ok(draft.isSuspended({ email }));
        assert.ok(!draft.canRead({ id: "vault" }, { email }));
        assert.ok(!draft.canWrite({ id: "vault" }, { email }));
        draft.getMember({ email })!.status = OrgMemberStatus.Active;
        await assert.rejects(owner.updateOrg(draft));
        await send("PATCH", path, active(true));
        const reactivated = await read();
        assert.ok(reactivated.canWrite({ id: "vault" }, { email }));
        reactivated.getMember({ email })!.status = OrgMemberStatus.Suspended;
        await owner.updateOrg(reactivated);
        await send("PATCH", path, active(false));
        await send("PATCH", path, active(true));
        assert.ok((await read()).isSuspended({ email }));
    });

    test("Enterprise without a provider can revoke sync before a safe downgrade and reconnection", async () => {
        const { send, read, owner, storage, server, settings, configure } = await setup();
        const { data } = await send("POST", "Users", user);
        const group = await send("POST", "Groups", { displayName: "Design", members: [{ value: data.id }] });
        await assert.rejects(assertDirectorySyncDisabled(storage), /disable Directory Sync/);
        const offline = await withoutProvider(owner);
        const status = await offline.getDirectorySettings("org");
        assert.ok(status.enabled && status.lastUpdate);
        assert.equal(status.secretToken, "");
        assert.equal(status.url, "");
        assert.equal(status.canRotate, false);
        const info = await offline.getAuthInfo();
        assert.equal(info.supportsDirectorySync, false);
        assert.ok(info.provisioning.orgs[0].features.directorySync.hidden);
        await assert.rejects(offline.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId: "org" })), {
            code: ErrorCode.NOT_SUPPORTED,
        });
        const protectedSpace = await offline.getOrg("org");
        assert.ok(protectedSpace.getMember({ email })?.directoryManaged);
        assert.ok(protectedSpace.getGroup("Design")?.directoryManaged);
        protectedSpace.groups[0].members = [];
        await assert.rejects(offline.updateOrg(protectedSpace), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });

        await offline.disableDirectorySync("org");
        await assertDirectorySyncDisabled(storage);
        const community = new Controller(server, owner.context);
        assert.equal((await send("GET", "Users")).status, 400);
        const draft = await community.getOrg("org");
        assert.ok(!draft.groups[0].directoryManaged && !draft.getMember({ email })!.directoryManaged);
        draft.groups = [];
        draft.members = [draft.members[0]];
        const local = await community.updateOrg(draft);
        local.groups.push(new Group({ name: "Design" }));
        local.members.push(new OrgMember({ email, status: OrgMemberStatus.Provisioned, name: "Local" }));
        await community.updateOrg(local);

        const restored = await configure();
        assert.notEqual(restored.secretToken, settings.secretToken);
        const space = await read();
        assert.ok(!space.getMember({ email })!.directoryManaged);
        assert.equal(space.getMember({ email })!.name, "Local");
        assert.ok(!space.getGroup("Design")!.directoryManaged);
        assert.deepEqual(space.getGroup("Design")!.members, []);
        const roster = await storage.get(ScimDirectory<any, any>, "org");
        assert.equal(roster.users[0].id, data.id);
        assert.equal(roster.groups[0].id, group.data.id);
    });

    test("edits without a provider preserve identity and prevent a later automatic reactivation", async () => {
        const { send, read, owner, storage } = await setup();
        const { data } = await send("POST", "Users", { ...user, active: false });
        const offline = await withoutProvider(owner);
        const account = await storage.get(Account, "member");
        account.email = "moved@example.test";
        await storage.save(account);
        const org = await storage.get(Org, "org");
        await offline.updateMetaData(org);
        await storage.save(org);
        const changed = await offline.getOrg("org");
        assert.ok(changed.getMember(account)?.directorySuspended);
        changed.invites.push(new Invite(account.email.toUpperCase()));
        await assert.rejects(offline.updateOrg(changed), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
        assert.equal((await send("PATCH", "Users/" + data.id, active(true))).status, 200);
        const restored = (await read()).getMember(account)!;
        assert.ok(restored.directoryManaged && !restored.directorySuspended);
        assert.equal(restored.status, OrgMemberStatus.Suspended);
    });

    test("a local suspension in Community supersedes the earlier directory suspension", async () => {
        const { send, read, owner, server, sync, configure } = await setup();
        const { data } = await send("POST", "Users", { ...user, active: false });
        await owner.disableDirectorySync("org");
        const community = new Controller(server, owner.context);
        const draft = await community.getOrg("org");
        draft.getMember({ email })!.status = OrgMemberStatus.Active;
        const local = await community.updateOrg(draft);
        local.getMember({ email })!.status = OrgMemberStatus.Suspended;
        await community.updateOrg(local);

        await configure();
        await sync.userUpdated({ id: data.id, email, active: true }, "org");
        const member = (await read()).getMember({ email })!;
        assert.ok(member.directoryManaged && !member.directorySuspended);
        assert.equal(member.status, OrgMemberStatus.Suspended);
    });

    test("a Space edit reads the directory policy once and the next edit sees changed scopes", async () => {
        const { send, read, owner, storage, configure } = await setup();
        await send("POST", "Groups", { displayName: "Design" });
        const draft = await read();
        const get = storage.get.bind(storage);
        let configReads = 0;
        storage.get = async (cls, id) => {
            const record = await get(cls, id);
            if (record.kind === "directoryconfig") configReads++;
            return record;
        };
        const saved = await owner.updateOrg(draft);
        assert.ok(saved.groups[0].directoryManaged);
        assert.equal(configReads, 1);
        await configure(true, false);
        const next = await read();
        next.groups = [];
        assert.equal((await owner.updateOrg(next)).groups.length, 0);
    });

    test("disconnect publishes the final revision even after the last managed entry disappears", async () => {
        const { send, read, owner, storage, server } = await setup();
        const { data } = await send("POST", "Groups", { displayName: "Temporary" });
        assert.equal((await send("DELETE", "Groups/" + data.id)).status, 204);
        const before = (await read()).revision;
        const stored = await storage.get(Account, "owner");
        assert.notEqual(stored.orgs[0].revision, before);
        assert.equal((await owner.getAccount()).orgs[0].revision, before);
        assert.equal((await owner.updateAccount(stored)).orgs[0].revision, before);
        assert.notEqual((await storage.get(Account, "owner")).orgs[0].revision, before);

        await owner.disableDirectorySync("org");
        assert.equal(await getOptional(storage, DirectoryRevision, "org"), undefined);
        await assertDirectorySyncDisabled(storage);
        const current = (await read()).revision;
        for (const id of ["owner", "member"]) {
            const account = await storage.get(Account, id);
            const community = new Controller(server, { ...owner.context, account });
            assert.equal((await community.getAccount()).orgs[0].revision, current);
        }
    });

    test("a profile rename returns the Space revision that replaced the directory revision", async () => {
        const { send, read, owner, storage } = await setup();
        await send("POST", "Groups", { displayName: "Design" });
        const account = await owner.getAccount();
        const before = account.orgs[0].revision;
        account.name = "Changed name";
        const updated = await owner.updateAccount(account);
        const current = (await read()).revision;
        assert.notEqual(current, before);
        assert.equal(updated.orgs[0].revision, current);
        assert.equal((await storage.get(Account, "owner")).orgs[0].revision, current);
    });

    test("a failed disconnect keeps the connection, revision and account summaries together", async () => {
        const { owner, storage, send, read, settings } = await setup();
        await send("POST", "Groups", { displayName: "Design" });
        const before = (await read()).revision;
        const stored = await storage.get(Account, "owner");
        const save = storage.save.bind(storage);
        storage.save = async (value) => {
            if (value instanceof Org) throw Error("failed Space write");
            await save(value);
        };
        await assert.rejects(owner.disableDirectorySync("org"), /failed Space write/);
        storage.save = save;
        assert.equal((await owner.getDirectorySettings("org")).secretToken, settings.secretToken);
        assert.equal((await storage.get(DirectoryRevision, "org")).revision, before);
        assert.equal((await storage.get(Account, "owner")).orgs[0].revision, stored.orgs[0].revision);
        await assert.rejects(assertDirectorySyncDisabled(storage), /disable Directory Sync/);
    });

    test("duplicate delivery records an attempt without advancing successful changes", async () => {
        const { send, owner, read } = await setup();
        const { data } = await send("POST", "Users", user);
        const before = await owner.getDirectorySettings("org");
        const revision = (await read()).revision;
        assert.equal(before.lastOperation, "user.create");
        assert.equal(before.lastOutcome, "changed");
        const path = "Users/" + data.id;
        const replay = await send("PATCH", path, active(true));
        assert.equal(replay.status, 200);
        assert.equal(replay.data.meta.lastModified, data.meta.lastModified);
        assert.equal((await read()).revision, revision);
        const after = await owner.getDirectorySettings("org");
        assert.equal(after.lastOperation, "user.update");
        assert.equal(after.lastOutcome, "unchanged");
        assert.equal(after.lastUpdate, before.lastUpdate);
        await send("PATCH", path, active("false"));
        const failed = await owner.getDirectorySettings("org");
        assert.equal(failed.lastOutcome, "error");
        assert.equal(failed.recentErrors[0].operation, "PATCH /Users");
    });

    test("case variants cannot create a duplicate identity or bypass the owner policy", async () => {
        const { send, read } = await setup();
        const owner = { ...user, userName: "OWNER@example.test", active: false };
        assert.equal((await send("POST", "Users", owner)).status, 409);
        const first = await send("POST", "Users", { ...user, userName: email.toUpperCase() });
        assert.equal(first.status, 201);
        assert.equal((await send("POST", "Users", user)).status, 409);
        const org = await read();
        assert.equal(org.members.length, 2);
        assert.equal(org.getMember({ email })?.accountId, "member");
        assert.ok(org.getMember({ email })?.directoryManaged);
    });

    test("an inactive new user cannot become active without invitation", async () => {
        const { send, read } = await setup();
        const other = "pending@example.test";
        const { data } = await send("POST", "Users", { ...user, userName: other, active: false });
        assert.ok((await read()).isSuspended({ email: other }));
        await send("PATCH", "Users/" + data.id, active(true));
        assert.equal((await read()).getMember({ email: other })!.status, OrgMemberStatus.Provisioned);
    });
    test("a rejected owner removal or suspension leaves trusted provisioning intact", async () => {
        const { send, storage, read } = await setup(true);
        const ownerEmail = "owner@example.test";
        const { data } = await send("POST", "Users", { ...user, userName: ownerEmail });
        const id = await getIdFromEmail(ownerEmail);
        const before = await storage.get(AccountProvisioning, id);
        before.orgs = ["org"];
        await storage.save(before);
        for (const [method, body] of [
            ["DELETE", undefined],
            ["PATCH", active(false)],
            ["PUT", { userName: ownerEmail, active: false }],
        ] as const) {
            assert.equal((await send(method, "Users/" + data.id, body)).status, 409);
            assert.equal((await storage.get(AccountProvisioning, id)).toJSON(), before.toJSON());
            assert.ok(await storage.get(OrgProvisioning, "org"));
            assert.ok((await read()).owner);
        }
    });
    test("a failed roster write cannot strand a Space group or link and can be retried", async () => {
        const { send, storage, read } = await setup();
        const save = storage.save.bind(storage);
        storage.save = async (value) => {
            if (value instanceof ScimDirectory) throw Error("disk");
            await save(value);
        };
        const create = () => send("POST", "Groups", { displayName: "Design" });
        assert.equal((await create()).status, 500);
        storage.save = save;
        assert.deepEqual((await read()).groups, []);
        assert.deepEqual((await getOptional(storage, DirectoryLinks, "org"))?.groups || [], []);
        assert.equal((await create()).status, 201);
    });
    test("overlapping creates preserve both groups, links and roster entries", async () => {
        const { send, storage, read, roster } = await setup();
        const names = ["Design", "Research"];
        const results = await Promise.all(names.map((displayName) => send("POST", "Groups", { displayName })));
        assert.deepEqual(
            results.map((r) => r.status),
            [201, 201]
        );
        assert.deepEqual((await roster()).groups.map((g) => g.displayName).sort(), names);
        assert.deepEqual((await storage.get(DirectoryLinks, "org")).groups.map((g) => g.name).sort(), names);
        assert.deepEqual((await read()).groups.map((g) => g.name).sort(), names);
    });
    test("an old Space edit cannot overwrite a committed directory event", async () => {
        const { send, read, owner } = await setup();
        const draft = await read();
        assert.equal((await send("POST", "Groups", { displayName: "Design" })).status, 201);
        draft.name = "Edited locally";
        await assert.rejects(owner.updateOrg(draft), { code: ErrorCode.OUTDATED_REVISION });
        assert.ok((await read()).getGroup("Design")?.directoryManaged);
    });

    test("scope changes import previously unseen entries and resolve their memberships", async () => {
        const { send, configure, read } = await setup();
        await configure(false, false);
        const { data } = await send("POST", "Users", { ...user, userName: "new@example.test" });
        await send("POST", "Groups", { displayName: "Team", members: [{ value: data.id }] });
        assert.equal((await read()).groups.length, 0);
        await configure(false, true);
        assert.ok((await read()).getGroup("Team")?.directoryManaged);
        await configure();
        assert.equal((await read()).getGroup("Team")!.members[0].email, "new@example.test");
    });
    test("deleting an upstream user with member sync off preserves the local member only", async () => {
        const { send, read, configure } = await setup();
        await configure(false, true);
        const { data } = await send("POST", "Users", user);
        await send("POST", "Groups", { displayName: "Group", members: [{ value: data.id }] });
        assert.equal((await read()).groups[0].members.length, 1);
        assert.equal((await send("DELETE", "Users/" + data.id)).status, 204);
        const org = await read();
        assert.ok(org.getMember({ email }));
        assert.equal(org.groups[0].members.length, 0);
    });

    test("a local rename with sync paused retains group identity and local grants", async () => {
        const { send, read, configure, owner } = await setup();
        await send("POST", "Groups", { displayName: "Design" });
        const id = (await read()).groups[0].id;
        await configure(true, false);
        const draft = await read();
        draft.groups[0].name = "Renamed locally";
        draft.groups[0].vaults = [{ id: "vault", readonly: true }];
        await owner.updateOrg(draft);
        await configure();
        const org = await read();
        assert.equal(org.groups.length, 1);
        assert.equal(org.getGroup("Design")?.id, id);
        assert.deepEqual(org.groups[0].vaults, draft.groups[0].vaults);
    });

    test("concurrent directory changes in two Spaces preserve shared account summaries", async () => {
        const { sync, storage } = await setup();
        const second = await storage.get(Org, "org");
        second.id = "second";
        await storage.save(second);
        await storage.save(new ScimConfig(second.id));
        const account = await storage.get(Account, "member");
        account.orgs.push(second.info, { id: "unrelated", name: "Unrelated", revision: "original" });
        await storage.save(account);
        const linked = { id: "remote", email, active: true };
        const spaces = ["org", second.id];
        await Promise.all(spaces.map((id) => sync.userCreated(linked, id)));
        await Promise.all(spaces.map((id) => sync.userDeleted(linked, id)));
        assert.deepEqual(
            (await storage.get(Account, "member")).orgs.map((o) => o.id),
            ["unrelated"]
        );
    });

    test("a large roster replay is idempotent and a rename avoids account and vault fan-out", async () => {
        const { sync, settings, storage, read } = await setup();
        const users = Array.from({ length: 1000 }, (_, i) => ({
            id: String(i),
            email: i + "@example.test",
            active: true,
        }));
        const groups = [{ id: "all", name: "All", memberIds: users.map((u) => u.id) }];
        const snapshot = { complete: true, users, groups };
        await sync.reconcile("org", settings.connectionId, snapshot);
        const org = await read();
        assert.equal(org.groups[0].members.length, 1000);
        await sync.reconcile("org", settings.connectionId, snapshot);
        assert.equal((await read()).revision, org.revision);
        const save = storage.save.bind(storage);
        const written: string[] = [];
        storage.save = async (value) => {
            written.push(value.kind);
            await save(value);
        };
        await sync.userUpdated({ ...users[0], name: "Renamed" }, "org");
        assert.deepEqual(written.sort(), ["directoryrevision", "org"]);
        assert.notEqual((await read()).revision, org.revision);
    });

    test("unknown group references fail atomically", async () => {
        const { send, read } = await setup();
        assert.equal(
            (await send("POST", "Groups", { displayName: "Team", members: [{ value: "missing" }] })).status,
            400
        );
        assert.equal((await read()).groups.length, 0);
    });
    test("only supported attributes are stored and returned, including nested updates", async () => {
        const { send, roster } = await setup();
        const { data } = await send("POST", "Users", {
            ...user,
            extra: "discard",
            password: "discard",
            name: { ...user.name, other: "discard" },
        });
        assert.ok(!JSON.stringify(data).includes("discard"));
        await send("PATCH", "Users/" + data.id, {
            Operations: [{ op: "replace", path: "name", value: { ...user.name, other: "discard" } }],
        });
        assert.ok(!(await roster()).toJSON().includes("discard"));
        assert.ok(!JSON.stringify((await send("GET", "Users")).data).includes("discard"));
    });

    test("deactivation cancels pending invites and blocks new invites only for that Space", async () => {
        const { send, storage, owner, read } = await setup();
        const org = await storage.get(Org, "org");
        const invite = Object.assign(new Invite(email), { id: "pending" });
        org.invites.push(invite);
        await storage.save(org);
        const auth = new Auth(email);
        await auth.init();
        auth.invites = ["pending", "elsewhere"].map((id) => ({
            id,
            orgName: id,
            orgId: id === "pending" ? "org" : "other",
            expires: new Date().toISOString(),
        }));
        await storage.save(auth);
        assert.equal((await send("POST", "Users", { ...user, active: false })).status, 201);
        const draft = await read();
        assert.equal(draft.invites.length, 0);
        assert.deepEqual(
            (await storage.get(Auth, auth.id)).invites.map((i) => i.id),
            ["elsewhere"]
        );
        draft.invites.push(invite);
        await assert.rejects(owner.updateOrg(draft), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
    });

    test("vault reads follow directory revisions and suspension stays local to the Space", async () => {
        const { send, storage, read, server } = await setup();
        const org = await storage.get(Org, "org");
        const other = Object.assign(new Org(), { id: "other", members: org.members });
        await storage.save(other);
        for (const [id, space] of [
            ["vault", org],
            ["elsewhere", other],
        ] as const) {
            space.members[1].vaults.push({ id, readonly: false });
            await storage.save(space);
            await storage.save(Object.assign(new Vault(), { id, org: space.info }));
        }
        const member = server.makeController({
            id: "test",
            account: await storage.get(Account, "member"),
            auth: new Auth(),
            session: new Session(),
            provisioning: new Provisioning(),
        });
        const { data } = await send("POST", "Users", user);
        assert.equal((await member.getVault("vault")).org?.revision, (await read()).revision);
        await send("PATCH", "Users/" + data.id, active(false));
        await assert.rejects(member.getVault("vault"), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
        assert.equal((await member.getVault("elsewhere")).id, "elsewhere");
        await send("PATCH", "Users/" + data.id, active(true));
        assert.equal((await member.getVault("vault")).id, "vault");
        assert.equal((await member.getAccount()).orgs[0].revision, (await read()).revision);
    });

    test("account changes keep the binding and group references but require verification", async () => {
        const { send, storage, owner, read } = await setup();
        const { data } = await send("POST", "Users", user);
        await send("POST", "Groups", { displayName: "Design", members: [{ value: data.id }] });
        const memberId = (await read()).getMember({ email })!.id;
        const path = "Users/" + data.id;
        await send("PATCH", path, active(false));
        const account = await storage.get(Account, "member");
        account.email = "moved@example.test";
        await storage.save(account);
        const org = await storage.get(Org, "org");
        await owner.updateMetaData(org);
        await storage.save(org);
        assert.equal((await send("PATCH", path, active(true))).status, 200);
        const updated = await read();
        const linked = updated.getMember(account)!;
        assert.ok(memberId && linked.directoryManaged);
        assert.equal(linked.id, memberId);
        assert.equal(linked.status, OrgMemberStatus.Suspended);
        assert.equal(updated.getGroup("Design")!.members[0].email, account.email);
        assert.equal((await storage.get(DirectoryLinks, "org")).users[0].accountId, "member");
        assert.equal((await send("DELETE", path)).status, 204);
        assert.equal((await read()).getMember(account), undefined);
    });

    test("a new signing epoch prevents automatic reactivation", async () => {
        const { send, storage, read } = await setup();
        const { data } = await send("POST", "Users", { ...user, active: false });
        const org = await storage.get(Org, "org");
        org.minMemberUpdated = new Date(org.getMember({ email })!.updated.getTime() + 1);
        await storage.save(org);
        await send("PATCH", "Users/" + data.id, active(true));
        assert.ok((await read()).isSuspended({ email }));
    });

    test("a trusted directory cannot cascade deletion into owned Space policies", async () => {
        const { send, storage } = await setup(true);
        const { data } = await send("POST", "Users", user);
        const policy = await storage.get(AccountProvisioning, await getIdFromEmail(email));
        policy.orgs = ["another"];
        await storage.save(policy);
        await storage.save(new OrgProvisioning({ orgId: "another" }));
        assert.equal((await send("DELETE", "Users/" + data.id)).status, 204);
        assert.ok(await storage.get(OrgProvisioning, "another"));
        assert.deepEqual((await storage.get(AccountProvisioning, policy.id)).orgs, ["another"]);
    });

    test("rolling back a late failure restores trusted provisioning and Space access together", async () => {
        const { send, storage, read, roster } = await setup(true);
        const { data } = await send("POST", "Users", user);
        const id = await getIdFromEmail(email);
        const policy = await storage.get(AccountProvisioning, id);
        const save = storage.save.bind(storage);
        storage.save = async (value) => {
            if (value instanceof ScimDirectory) throw Error("disk");
            await save(value);
        };
        assert.equal((await send("DELETE", "Users/" + data.id)).status, 500);
        storage.save = save;
        assert.equal((await storage.get(AccountProvisioning, id)).toJSON(), policy.toJSON());
        assert.ok((await read()).getMember({ email })?.directoryManaged);
        assert.equal((await roster()).users[0].id, data.id);
        assert.equal((await storage.get(Account, "member")).orgs[0].id, "org");
    });

    test("rotation between authorization and body completion invalidates the pending request", async () => {
        const { scim, owner, send, read } = await setup();
        const readBody = scim["_readWriteBody"].bind(scim);
        scim["_readWriteBody"] = async (request) => {
            await owner.rotateDirectoryToken("org");
            return readBody(request);
        };
        assert.equal((await send("POST", "Groups", { displayName: "Design" })).status, 401);
        assert.equal((await read()).groups.length, 0);
        assert.equal((await owner.getDirectorySettings("org")).lastUpdate, "");
    });

    test("scope reconciliation rolls back settings if import conflicts with a local group", async () => {
        const { configure, send, owner, read } = await setup();
        await configure(true, false);
        const draft = await read();
        draft.groups.push(new Group({ name: "Design" }));
        await owner.updateOrg(draft);
        assert.equal((await send("POST", "Groups", { displayName: "Design" })).status, 201);
        await assert.rejects(configure());
        assert.equal((await owner.getDirectorySettings("org")).syncGroups, false);
        assert.ok(!(await read()).groups[0].directoryManaged);
    });

    test("complete and incremental snapshots share conflict handling, identity and poll activity", async () => {
        const { sync, settings, owner, read } = await setup();
        assert.equal(settings.connectionId, "scim:org");
        assert.ok(settings.canRotate);
        const users = [{ id: "remote", email, name: "Member", active: true }];
        const groups = [{ id: "design", name: "Design", memberIds: ["remote"] }];
        const reconcile = (complete: boolean, includeUsers: boolean, includeGroups: boolean) =>
            sync.reconcile("org", settings.connectionId, {
                complete,
                users: includeUsers ? users : [],
                groups: includeGroups ? groups : [],
            });
        await reconcile(false, true, true);
        const first = await owner.getDirectorySettings("org");
        assert.ok(first.lastAttempt && first.lastUpdate && !first.lastPoll);
        const before = (await read()).revision;
        await reconcile(true, true, true);
        assert.equal((await read()).revision, before);
        const polled = await owner.getDirectorySettings("org");
        assert.ok(polled.lastPoll);
        assert.equal(polled.lastUpdate, first.lastUpdate);
        await reconcile(false, false, true);
        assert.equal((await read()).getGroup("Design")!.members.length, 1);
        await assert.rejects(reconcile(true, false, true));
        assert.equal((await read()).revision, before);
        const failure = await owner.getDirectorySettings("org");
        assert.equal(failure.recentErrors[0].status, undefined);
        assert.equal(failure.lastPoll, polled.lastPoll);
        await sync.reconcile("org", "other:org", { complete: true, users: [], groups: [] });
        assert.equal((await read()).revision, before);
        await reconcile(true, false, false);
        assert.equal((await read()).getMember({ email }), undefined);
        assert.equal((await read()).groups.length, 0);
    });

    test("the dispatcher returns individual resources, filtered totals and real page sizes", async () => {
        const { send } = await setup();
        const { data } = await send("POST", "Users", user);
        const second = await send("POST", "Users", {
            ...user,
            userName: "second@example.test",
            externalId: "user two",
        });
        assert.deepEqual((await send("GET", "Users/" + data.id)).data, data);
        assert.equal((await send("GET", "Users/absent")).status, 404);
        assert.equal((await send("GET", "Groups/absent")).status, 404);
        assert.equal((await send("GET", "Users/one/extra")).status, 404);
        const page = (await send("GET", "Users?startIndex=2&count=5")).data;
        assert.deepEqual([page.totalResults, page.startIndex, page.itemsPerPage], [2, 2, 1]);
        assert.deepEqual(page.Resources, [second.data]);
        const filter = encodeURIComponent('externalId eq "user two"');
        const empty = (await send("GET", "Users?count=0&filter=" + filter)).data;
        assert.deepEqual([empty.totalResults, empty.Resources], [1, []]);
        for (const query of ["filter=unknown", "count=1.5", "startIndex=x", "filter=userName%20ne%20abc"])
            assert.equal((await send("GET", "Users?" + query)).status, 400);
    });

    test("Okta can echo the group ID when pushing names and membership changes", async () => {
        const { send, read } = await setup();
        const { data: member } = await send("POST", "Users", user);
        const { data: group } = await send("POST", "Groups", { displayName: "Design" });
        const patch = (...Operations: object[]) =>
            send("PATCH", "Groups/" + group.id, {
                schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
                Operations,
            });
        const rename = { op: "replace", value: { id: group.id, displayName: "Team" } };
        assert.equal((await patch(rename)).status, 200);
        const revision = (await read()).revision;
        assert.equal((await patch(rename)).data.id, group.id);
        assert.equal((await read()).revision, revision);

        const add = { op: "add", path: "members", value: [{ value: member.id }] };
        assert.equal((await patch(rename, add)).status, 200);
        assert.equal((await read()).getGroup("Team")!.members[0].email, email);
        const remove = { op: "remove", path: 'members[value eq "' + member.id + '"]' };
        assert.equal((await patch(rename, remove)).status, 200);
        assert.deepEqual((await read()).getGroup("Team")!.members, []);
    });

    test("group IDs cannot be changed or removed, even after a valid operation", async () => {
        const { send, read } = await setup();
        const { data: group } = await send("POST", "Groups", { displayName: "Design" });
        const path = "Groups/" + group.id;
        const revision = (await read()).revision;
        for (const operation of [
            { op: "replace", value: { displayName: "Changed", id: "another" } },
            { op: "replace", path: "id", value: "another" },
            { op: "remove", path: "id" },
            { op: "add", path: "id", value: group.id },
        ]) {
            const Operations = [{ op: "replace", path: "displayName", value: "Renamed" }, operation];
            assert.equal((await send("PATCH", path, { Operations })).status, 400);
        }
        assert.deepEqual((await send("GET", path)).data, group);
        assert.equal((await read()).revision, revision);
    });

    test("group patches replace, remove, deduplicate and reject invalid operations atomically", async () => {
        const { send, read, roster } = await setup();
        const { data } = await send("POST", "Users", user);
        const group = await send("POST", "Groups", { displayName: "Design", other: "discard" });
        const path = "Groups/" + group.data.id;
        const ref = { value: data.id, extra: "discard" };
        const patch = (...Operations: object[]) => send("PATCH", path, { Operations });
        assert.equal((await patch({ op: "Replace", value: { members: [ref, ref], displayName: "Team" } })).status, 200);
        assert.equal((await read()).getGroup("Team")!.members.length, 1);
        assert.ok(!(await roster()).toJSON().includes("discard"));
        assert.equal((await patch({ op: "remove", path: 'members[value eq "' + data.id + '"]' })).status, 200);
        assert.deepEqual((await read()).getGroup("Team")!.members, []);
        assert.equal((await patch({ op: "add", path: "members", value: [ref] })).status, 200);
        assert.equal(
            (
                await patch(
                    { op: "replace", path: "displayName", value: "Changed" },
                    { op: "add", path: "members", value: [{ value: "missing" }] }
                )
            ).status,
            400
        );
        assert.equal((await send("GET", path)).data.displayName, "Team");
        assert.equal((await patch({ op: "remove", path: "members" })).status, 200);
        assert.deepEqual((await read()).getGroup("Team")!.members, []);
    });
});
