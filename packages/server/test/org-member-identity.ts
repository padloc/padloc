import { strict as assert } from "assert";
import { suite, test, beforeEach, afterEach } from "mocha";
import { Account } from "@padloc/core/src/account";
import { GetAttachmentParams } from "@padloc/core/src/api";
import { Attachment, MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { Auth } from "@padloc/core/src/auth";
import { ErrorCode } from "@padloc/core/src/error";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Group, Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Controller, Server, ServerConfig } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Vault } from "@padloc/core/src/vault";
import { NodePlatform } from "../src/platform/node";

suite("Organization member identity", () => {
    const previousPlatform = getPlatform();
    let storage: MemoryStorage;
    let server: Server;
    let org: Org;
    const denied = { code: ErrorCode.INSUFFICIENT_PERMISSIONS };

    function controller(id: string) {
        return new Controller(server, {
            id: "request",
            account: Object.assign(new Account(), { id, email: id + "@example.com" }),
            auth: new Auth(),
            session: new Session(),
            provisioning: new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] }),
        });
    }

    beforeEach(async () => {
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        server = new Server(
            new ServerConfig(),
            storage,
            new StubMessenger(),
            undefined,
            [],
            new MemoryAttachmentStorage()
        );
        org = new Org();
        org.id = "org";
        for (const [id, role] of [
            ["owner", OrgRole.Owner],
            ["admin", OrgRole.Admin],
            ["member", OrgRole.Member],
        ] as const) {
            const email = id + "@example.com";
            await storage.save(Object.assign(new Account(), { id, email }));
            org.members.push(
                new OrgMember({
                    accountId: id,
                    email,
                    role,
                    status: OrgMemberStatus.Active,
                    publicKey: new Uint8Array([1]),
                    signature: new Uint8Array([2]),
                    orgSignature: new Uint8Array([3]),
                })
            );
        }
        await storage.save(org);
        org = new Org().fromJSON(org.toJSON());
    });

    afterEach(() => setPlatform(previousPlatform));

    test("without a directory store only the owner can read the empty directory settings", async () => {
        const owner = controller("owner");
        assert.equal((await owner.getAuthInfo()).supportsDirectorySync, false);
        assert.equal((await owner.getDirectorySettings(org.id)).enabled, false);
        await assert.rejects(controller("admin").getDirectorySettings(org.id), denied);
        await assert.rejects(controller("admin").disableDirectorySync(org.id), denied);
    });

    test("the server assigns distinct IDs and preserves them across older clients and group renames", async () => {
        const owner = controller("owner");
        org.members.push(
            new OrgMember({ id: "untrusted", email: "pending@example.com", status: OrgMemberStatus.Provisioned })
        );
        org.groups.push(new Group({ id: "untrusted", name: "Team" }));
        const saved = await owner.updateOrg(org);
        const ids = [...saved.members, ...saved.groups].map((entry) => entry.id);
        assert.equal(new Set(ids).size, ids.length);
        for (const id of ids)
            assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

        const legacy = saved.toRaw();
        for (const entry of [...legacy.members, ...legacy.groups]) delete entry.id;
        const updated = await owner.updateOrg(new Org().fromRaw(legacy));
        assert.deepEqual(
            [...updated.members, ...updated.groups].map((entry) => entry.id),
            ids
        );

        const groupId = updated.groups[0].id;
        updated.members[1].id = updated.members[0].id;
        updated.groups[0].name = "Renamed";
        updated.groups.push(new Group({ id: groupId, name: "Copy" }));
        const renamed = await owner.updateOrg(updated);
        assert.equal(renamed.members[1].id, ids[1]);
        assert.equal(renamed.getGroup("Renamed")!.id, groupId);
        assert.notEqual(renamed.getGroup("Copy")!.id, groupId);
    });

    test("confirming a membership keeps its ID but replacing the account creates a new one", async () => {
        const owner = controller("owner");
        const email = "pending@example.com";
        org.members.push(new OrgMember({ email, status: OrgMemberStatus.Provisioned }));
        const pending = await owner.updateOrg(org);
        const membershipId = pending.getMember({ email })!.id;
        assert.ok(membershipId);
        await storage.save(Object.assign(new Account(), { id: "first", email }));
        Object.assign(pending.getMember({ email })!, { accountId: "first", status: OrgMemberStatus.Active });
        const confirmed = await owner.updateOrg(pending);
        assert.equal(confirmed.getMember({ email })!.id, membershipId);
        await storage.save(Object.assign(new Account(), { id: "replacement", email }));
        confirmed.getMember({ email })!.accountId = "replacement";
        const replaced = await owner.updateOrg(confirmed);
        assert.notEqual(replaced.getMember({ email })!.id, membershipId);
    });

    test("an admin cannot replace the owner account or gain deletion rights", async () => {
        const admin = controller("admin");
        org.members[0].accountId = "admin";
        await assert.rejects(admin.updateOrg(org), denied);
        await assert.rejects(admin.deleteOrg(org.id), denied);
        assert.equal((await controller("owner").getOrg(org.id)).owner?.accountId, "owner");
        assert.deepEqual((await storage.get(Account, "admin")).orgs, []);
    });

    for (const field of ["publicKey", "signature", "orgSignature"] as const) {
        test("an admin cannot replace a member's " + field, async () => {
            org.members[2][field] = new Uint8Array([4]);
            await assert.rejects(controller("admin").updateOrg(org), denied);
        });
    }

    test("an admin cannot rebind a member to a different account", async () => {
        org.members[2].accountId = "other";
        await assert.rejects(controller("admin").updateOrg(org), denied);
    });

    test("an admin cannot duplicate an existing member", async () => {
        org.members.push(org.members[1].clone());
        await assert.rejects(controller("admin").updateOrg(org), denied);
    });

    test("even owner updates require unique account IDs and email addresses and a single owner", async () => {
        const owner = controller("owner");
        for (const change of [{ accountId: "admin" }, { email: "admin@example.com" }, { role: OrgRole.Owner }]) {
            const update = new Org().fromJSON(org.toJSON());
            Object.assign(update.members[2], change);
            await assert.rejects(owner.updateOrg(update), { code: ErrorCode.BAD_REQUEST });
        }
        org.members[0].role = OrgRole.Admin;
        await assert.rejects(owner.updateOrg(org), { code: ErrorCode.BAD_REQUEST });
    });

    test("an admin email alone does not grant access to a different account", async () => {
        org.members[1].accountId = "previous-account";
        await storage.save(org);
        await assert.rejects(controller("admin").updateOrg(org), denied);
    });

    test("suspended admins cannot update the organization or manage vaults", async () => {
        const admin = controller("admin");
        org.members[1].status = OrgMemberStatus.Suspended;
        await storage.save(org);
        const vault = Object.assign(new Vault(), { id: "vault", org: org.info });
        await storage.save(vault);
        await assert.rejects(admin.updateOrg(org), denied);
        await assert.rejects(admin.createVault(vault), denied);
        await assert.rejects(admin.deleteVault(vault.id), denied);
    });

    for (const assignment of ["direct", "group"]) {
        test(`suspension blocks attachment downloads with a retained ${assignment} assignment`, async () => {
            const api = controller("member");
            const member = org.getMember({ email: "member@example.com" })!;
            const vault = Object.assign(new Vault(), { id: "shared", org: org.info });
            await storage.save(vault);
            org.vaults.push({ id: vault.id, name: vault.name });
            const access = { id: vault.id, readonly: true };
            if (assignment === "direct") {
                member.vaults.push(access);
            } else {
                org.groups.push(new Group({ name: "Team", members: [{ email: member.email }], vaults: [access] }));
            }
            await storage.save(org);
            const params = new GetAttachmentParams({ vault: vault.id, id: "file" });
            const attachment = new Attachment({ vault: vault.id, id: params.id });
            await server.attachmentStorage.put(attachment);
            assert.equal(await api.getAttachment(params), attachment);

            member.status = OrgMemberStatus.Suspended;
            await storage.save(org);
            await assert.rejects(api.getVault(vault.id), denied);
            await assert.rejects(api.getAttachment(params), denied);
            await assert.rejects(
                api.getAttachment(new GetAttachmentParams({ vault: vault.id, id: "missing" })),
                denied
            );

            member.status = OrgMemberStatus.Active;
            await storage.save(org);
            assert.equal(await api.getAttachment(params), attachment);
        });
    }

    test("private attachments remain accessible only to their owner", async () => {
        const vault = Object.assign(new Vault(), { id: "private", owner: "member" });
        await storage.save(vault);
        const params = new GetAttachmentParams({ vault: vault.id, id: "file" });
        const attachment = new Attachment({ vault: vault.id, id: params.id });
        await server.attachmentStorage.put(attachment);
        assert.equal(await controller("member").getAttachment(params), attachment);
        await assert.rejects(controller("admin").getAttachment(params), denied);
    });

    test("admins can change vault assignments with independently decoded member keys", async () => {
        const vault = Object.assign(new Vault(), { id: "vault", org: org.info });
        await storage.save(vault);
        org.vaults.push({ id: vault.id, name: vault.name });
        await storage.save(org);
        const update = new Org().fromJSON(org.toJSON());
        update.members[2].vaults = [{ id: vault.id, readonly: true }];
        update.members[2].updated = new Date(12345);
        await controller("admin").updateOrg(update);
        const saved = await storage.get(Org, org.id);
        assert.deepEqual(saved.members[2].vaults, update.members[2].vaults);
        assert.deepEqual(saved.members[2].updated, org.members[2].updated);
    });

    test("owners can transfer ownership", async () => {
        org.members[0].role = OrgRole.Admin;
        org.members[1].role = OrgRole.Owner;
        await controller("owner").updateOrg(org);
        assert.equal((await storage.get(Org, org.id)).owner?.accountId, "admin");
    });

    test("owners can reactivate after an email change", async () => {
        org.members[0].status = OrgMemberStatus.Suspended;
        await storage.save(org);
        org.members[0].status = OrgMemberStatus.Active;
        await controller("owner").updateOrg(org);
        assert.equal((await storage.get(Org, org.id)).members[0].status, OrgMemberStatus.Active);
    });
});
