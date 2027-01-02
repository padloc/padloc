import { strict as assert } from "assert";
import { randomBytes } from "crypto";
import { once } from "events";
import { Server as HttpServer } from "http";
import { AddressInfo } from "net";
import { afterEach, beforeEach, suite, test } from "mocha";
import { Account } from "@padloc/core/src/account";
import { API, GetAttachmentParams } from "@padloc/core/src/api";
import { Attachment, MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { AccountStatus, Auth } from "@padloc/core/src/auth";
import { Client } from "@padloc/core/src/client";
import { ErrorCode } from "@padloc/core/src/error";
import { KeyStoreEntry } from "@padloc/core/src/key-store";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Group, Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { DeviceInfo, getPlatform, setPlatform } from "@padloc/core/src/platform";
import { BasicProvisioner } from "@padloc/core/src/provisioning";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Vault } from "@padloc/core/src/vault";
import { NodePlatform } from "../src/platform/node";
import { HTTPReceiver, HTTPReceiverConfig, HTTPSender } from "../src/transport/http";

const denied = ErrorCode.INSUFFICIENT_PERMISSIONS;
const invalid = ErrorCode.INVALID_SESSION;
const email = "member@example.test";
const registration = { account: Object.assign(new Account(), { email }).toRaw(), auth: new Auth(email).toRaw() };

// Each registered RPC must supply a policy and a request that reaches its authorization boundary.
// Session bootstrap and token flows have their own expected errors rather than requiring a session.
type Policy = { policy: string; input?: unknown; error: ErrorCode; admin?: boolean };
const session = (policy: string, input?: unknown): Policy => ({ policy, input, error: invalid });
const administrator: Policy = { policy: "server administrator session", input: {}, error: invalid, admin: true };
const policies: Record<Exclude<keyof API, "handlerDefinitions">, Policy> = {
    startRegisterAuthenticator: session("own authenticator", {}),
    completeRegisterAuthenticator: session("own pending authenticator", {}),
    deleteAuthenticator: session("own authenticator", "id"),
    startAuthRequest: {
        policy: "public challenge initiation requires an available authenticator",
        input: { email },
        error: ErrorCode.NOT_FOUND,
    },
    completeAuthRequest: {
        policy: "pending challenge",
        input: { email, id: "missing" },
        error: ErrorCode.AUTHENTICATION_FAILED,
    },
    startCreateSession: {
        policy: "trusted device or verified login",
        input: { email },
        error: ErrorCode.AUTHENTICATION_REQUIRED,
    },
    completeCreateSession: {
        policy: "pending session and proof",
        input: { accountId: "member", srpId: "missing" },
        error: invalid,
    },
    updateAuth: session("own authentication settings", {}),
    revokeSession: session("own session", "member-session"),
    createAccount: {
        policy: "verified signup when required",
        input: registration,
        error: ErrorCode.AUTHENTICATION_FAILED,
    },
    recoverAccount: {
        policy: "verified account recovery",
        input: registration,
        error: ErrorCode.AUTHENTICATION_FAILED,
    },
    changeEmail: {
        policy: "verified new email and account session",
        input: { email },
        error: ErrorCode.AUTHENTICATION_FAILED,
    },
    getAccount: session("self or server administrator", "member"),
    getAuthInfo: session("own authentication details"),
    updateAccount: session("own account", registration.account),
    deleteAccount: session("self or server administrator", "member"),
    createOrg: session("provisioned account", Object.assign(new Org(), { name: "New" }).toRaw()),
    getOrg: session("member or server administrator", "org"),
    updateOrg: session(
        "owner or active admin within delegated permissions",
        Object.assign(new Org(), { id: "org" }).toRaw()
    ),
    getDirectorySettings: session("active Space owner", "org"),
    updateDirectorySettings: session("active Space owner with directory sync", { orgId: "org" }),
    rotateDirectoryToken: session("active Space owner with directory sync", "org"),
    disableDirectorySync: session("active Space owner", "org"),
    deleteOrg: session("owner or server administrator", "org"),
    createVault: session("organization vault manager", { org: { id: "org" } }),
    getVault: session("private owner or assigned reader", "shared"),
    updateVault: session("private owner or assigned writer", { id: "shared" }),
    deleteVault: session("organization vault manager", "shared"),
    getInvite: session("owner or invite recipient", { org: "org", id: "invite" }),
    acceptInvite: session("invite recipient", { invitee: { email } }),
    createAttachment: session("vault writer", { vault: "shared" }),
    getAttachment: session("vault reader", { vault: "shared", id: "file" }),
    deleteAttachment: session("vault writer", { vault: "shared", id: "file" }),
    getLegacyData: session("matching account or verified legacy access", { email }),
    deleteLegacyAccount: session("own legacy account"),
    createKeyStoreEntry: session("own eligible authenticator", {}),
    getKeyStoreEntry: session("verified key store access", {}),
    deleteKeyStoreEntry: session("entry owner", "id"),
    removeTrustedDevice: session("own trusted device", "id"),
    listAccounts: administrator,
    listOrgs: administrator,
    listChangeLogEntries: administrator,
    listRequestLogEntries: administrator,
};

suite("Authorization over HTTP", () => {
    let previous: ReturnType<typeof getPlatform>;
    let listener: HttpServer;
    let storage: MemoryStorage;
    let owner: Client;
    let member: Client;
    let anonymous: Client;
    let sender: HTTPSender;
    const file = new GetAttachmentParams({ vault: "shared", id: "file" });

    // Seed existing sessions. Requests and responses still use the real signing and transport code.
    async function sessionClient(id: string, org?: Org, asAdmin = false) {
        const account = Object.assign(new Account(), { id, email: id + "@example.test", orgs: org ? [org.info] : [] });
        const auth = new Auth(account.email);
        await auth.init();
        auth.account = id;
        auth.accountStatus = AccountStatus.Active;
        if (asAdmin) {
            auth.sessions = (await storage.get(Auth, auth.id)).sessions;
        }
        const session = Object.assign(new Session(), {
            id: id + (asAdmin ? "-admin-session" : "-session"),
            account: id,
            key: new Uint8Array(randomBytes(32)),
            created: new Date(),
            lastUsed: new Date(),
            asAdmin,
        });
        auth.sessions.push(session.info);
        await storage.save(account);
        await storage.save(auth);
        await storage.save(session);
        return new Client({ account, session, device: new DeviceInfo() }, sender);
    }

    beforeEach(async () => {
        previous = getPlatform();
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        const files = new MemoryAttachmentStorage();
        const server = new Server(
            new ServerConfig({ defaultAuthTypes: [], admins: ["operator@example.test"] }),
            storage,
            new StubMessenger(),
            undefined,
            [],
            files,
            new BasicProvisioner(storage)
        );
        server.legacyServer = {
            getStore: async () => null,
            deleteAccount: async () => {
                throw new Error("Unexpected legacy deletion");
            },
        };
        const org = Object.assign(new Org(), { id: "org", name: "Team" });
        for (const [id, role] of [
            ["owner", OrgRole.Owner],
            ["member", OrgRole.Member],
        ] as const) {
            const entry = new OrgMember({
                accountId: id,
                email: id + "@example.test",
                role,
                status: OrgMemberStatus.Active,
            });
            entry.vaults.push({ id: "shared", readonly: false });
            org.members.push(entry);
        }
        org.vaults.push({ id: "shared", name: "Shared" });
        await storage.save(org);
        await storage.save(Object.assign(new Vault(), { id: "shared", org: org.info, name: "Shared", owner: "owner" }));
        await files.put(new Attachment({ id: file.id, vault: file.vault }));
        const config = Object.assign(new HTTPReceiverConfig(), { host: "127.0.0.1", port: 0 });
        listener = new HTTPReceiver(config).listen((req) => server.handle(req));
        await once(listener, "listening");
        sender = new HTTPSender(`http://127.0.0.1:${(listener.address() as AddressInfo).port}`);
        anonymous = new Client({ session: null, account: null, device: new DeviceInfo() }, sender);
        owner = await sessionClient("owner", org);
        member = await sessionClient("member", org);
    });

    afterEach(async () => {
        setPlatform(previous);
        if (listener?.listening)
            await new Promise<void>((resolve, reject) => listener.close((e) => (e ? reject(e) : resolve())));
    });

    test("every registered RPC has exactly one tested policy", () => {
        assert.deepEqual(new API().handlerDefinitions.map((d) => d.method).sort(), Object.keys(policies).sort());
    });

    test("Community hides unsupported features for both the owner and members", async () => {
        for (const client of [owner, member]) {
            const info = await client.getAuthInfo();
            assert.deepEqual(info.serverCapabilities, ["passkeys"]);
            assert.ok(info.supportsPasskeys);
            assert.ok(!info.supportsDirectorySync);
            const { directorySync, addGroup } = info.provisioning.orgs[0].features;
            assert.ok(directorySync.hidden && directorySync.disabled);
            assert.ok(!addGroup.hidden && !addGroup.disabled);
        }
    });

    test("retired v3 methods are not registered", async () => {
        for (const method of [
            "requestMFACode",
            "retrieveMFAToken",
            "initAuth",
            "createSession",
            "getBillingProviders",
        ]) {
            await assert.rejects(anonymous.call(method, [{ email }]), { code: ErrorCode.INVALID_REQUEST }, method);
        }
    });

    for (const [method, { policy, input, error, admin }] of Object.entries(policies)) {
        test(`${method} — ${policy}`, async () => {
            assert.ok(policy.trim());
            const params = input === undefined ? [] : [input];
            await assert.rejects(anonymous.call(method, params), { code: error });
            if (admin) await assert.rejects(owner.call(method, params), { code: denied });
        });
    }

    async function changeMember(change: (entry: OrgMember, org: Org) => void) {
        const org = await owner.getOrg("org");
        change(org.getMember({ email })!, org);
        await owner.updateOrg(org);
    }

    test("promotion and demotion take effect in the same session", async () => {
        const create = async () =>
            member.createVault(Object.assign(new Vault(), { org: (await member.getOrg("org")).info, name: "New" }));
        await assert.rejects(create(), { code: denied });
        await changeMember((entry) => (entry.role = OrgRole.Admin));
        const created = await create();
        await changeMember((entry) => (entry.role = OrgRole.Member));
        await assert.rejects(member.deleteVault(created.id), { code: denied });
        assert.equal((await storage.get(Vault, created.id)).name, "New");
    });

    test("suspension and reactivation affect vaults and attachments immediately", async () => {
        const vault = await member.getVault("shared");
        assert.equal((await member.getAttachment(file)).id, file.id);
        await changeMember((entry) => (entry.status = OrgMemberStatus.Suspended));
        await assert.rejects(member.getVault(vault.id), { code: denied });
        await assert.rejects(member.updateVault(vault), { code: denied });
        await assert.rejects(member.getAttachment(file), { code: denied });
        await changeMember((entry) => (entry.status = OrgMemberStatus.Active));
        assert.equal((await member.getVault(vault.id)).id, vault.id);
        assert.equal((await member.getAttachment(file)).id, file.id);
    });

    test("removal revokes organization and vault access without ending the account session", async () => {
        await member.getVault("shared");
        const org = await owner.getOrg("org");
        await org.removeMember({ email }, false);
        await owner.updateOrg(org);
        await assert.rejects(member.getOrg("org"), { code: denied });
        await assert.rejects(member.getVault("shared"), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(member.getAttachment(file), { code: denied });
        assert.equal((await member.getAccount()).id, "member");
    });

    test("ownership transfer changes who can assign roles in both existing sessions", async () => {
        await member.getOrg("org");
        await changeMember((entry, org) => {
            org.getMember({ email: "owner@example.test" })!.role = OrgRole.Admin;
            entry.role = OrgRole.Owner;
        });
        const org = await owner.getOrg("org");
        org.getMember({ email: "owner@example.test" })!.role = OrgRole.Member;
        await assert.rejects(owner.updateOrg(org), { code: denied });
        await member.updateOrg(org);
        assert.equal((await owner.getOrg("org")).getMember({ email: "owner@example.test" })!.role, OrgRole.Member);
    });

    test("an assignment can become read-only and then be revoked without replacing the session", async () => {
        await member.updateVault(await member.getVault("shared"));
        await changeMember((entry) => (entry.vaults[0].readonly = true));
        const snapshot = await member.getVault("shared");
        await assert.rejects(member.updateVault(snapshot), { code: denied });
        await assert.rejects(member.deleteAttachment(file), { code: denied });
        assert.equal((await member.getAttachment(file)).id, file.id);
        assert.equal((await storage.get(Vault, "shared")).revision, snapshot.revision);
        await changeMember((entry) => (entry.vaults = []));
        await assert.rejects(member.getVault("shared"), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(member.getAttachment(file), { code: denied });
    });

    test("suspension blocks management even when an admin retains their role", async () => {
        await changeMember((entry) => (entry.role = OrgRole.Admin));
        const org = await member.getOrg("org");
        const vault = await member.createVault(Object.assign(new Vault(), { org: org.info, name: "Managed" }));
        await changeMember((entry) => (entry.status = OrgMemberStatus.Suspended));
        await assert.rejects(member.deleteVault(vault.id), { code: denied });
        assert.equal((await storage.get(Vault, vault.id)).name, "Managed");
        await changeMember((entry) => (entry.status = OrgMemberStatus.Active));
        await member.deleteVault(vault.id);
        await assert.rejects(storage.get(Vault, vault.id), { code: ErrorCode.NOT_FOUND });
    });

    test("server administrators need an administrative session to read another account", async () => {
        const operator = await sessionClient("operator");
        await assert.rejects(operator.getAccount("member"), { code: invalid });
        const elevated = await sessionClient("operator", undefined, true);
        assert.equal((await elevated.getAccount("member")).id, "member");
        await assert.rejects(operator.getAccount("member"), { code: invalid });
    });

    test("group removal revokes inherited access in an existing session", async () => {
        await changeMember((entry, org) => {
            org.groups.push(new Group({ name: "Team", members: [{ email }], vaults: entry.vaults }));
            entry.vaults = [];
        });
        assert.equal((await member.getAttachment(file)).id, file.id);
        await changeMember((_entry, org) => (org.groups[0].members = []));
        await assert.rejects(member.getVault("shared"), { code: ErrorCode.NOT_FOUND });
        await assert.rejects(member.getAttachment(file), { code: denied });
    });

    test("organization privileges do not grant control of another account's sessions or key store", async () => {
        const entry = new KeyStoreEntry({ accountId: "member", authenticatorId: "device", data: new Uint8Array([1]) });
        await entry.init();
        await storage.save(entry);
        await assert.rejects(owner.revokeSession(member.session!.id), { code: denied });
        await assert.rejects(owner.deleteKeyStoreEntry(entry.id), { code: denied });
        assert.equal((await member.getAccount()).id, "member");
        assert.equal((await storage.get(KeyStoreEntry, entry.id)).accountId, "member");
        await member.deleteKeyStoreEntry(entry.id);
        await assert.rejects(storage.get(KeyStoreEntry, entry.id), { code: ErrorCode.NOT_FOUND });
    });

    test("revoked and expired sessions cannot be reused", async () => {
        await member.getAccount();
        await member.revokeSession(member.session!.id);
        await assert.rejects(member.getAccount(), { code: invalid });
        const expired = await storage.get(Session, owner.session!.id);
        expired.expires = new Date(0);
        await storage.save(expired);
        await assert.rejects(owner.getAccount(), { code: ErrorCode.SESSION_EXPIRED });
    });
});
