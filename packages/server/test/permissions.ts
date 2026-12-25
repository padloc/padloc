import { strict as assert } from "assert";
import { afterEach, beforeEach, suite, test } from "mocha";
import { Account } from "@padloc/core/src/account";
import { DeleteAttachmentParams, GetAttachmentParams, GetInviteParams } from "@padloc/core/src/api";
import { Attachment, MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { Auth } from "@padloc/core/src/auth";
import { ErrorCode } from "@padloc/core/src/error";
import { Invite } from "@padloc/core/src/invite";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Group, Org, OrgMember, OrgMemberStatus, OrgRole, ScimSettings } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Controller, Server, ServerConfig } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Vault } from "@padloc/core/src/vault";
import { NodePlatform } from "../src/platform/node";

const members = {
    owner: OrgRole.Owner,
    admin: OrgRole.Admin,
    suspendedAdmin: OrgRole.Admin,
    writer: OrgRole.Member,
    reader: OrgRole.Member,
    unassigned: OrgRole.Member,
    suspended: OrgRole.Member,
};
type Actor = keyof typeof members | "anonymous" | "outsider" | "invitee" | "operator" | "operatorNormalSession";
const memberIds = Object.keys(members) as (keyof typeof members)[];
const actors: Actor[] = [...memberIds, "anonymous", "outsider", "invitee", "operator", "operatorNormalSession"];
const denied = ErrorCode.INSUFFICIENT_PERMISSIONS;
const hidden = ErrorCode.NOT_FOUND;
const invalid = ErrorCode.INVALID_SESSION;
const email = (id: string) => id + "@example.test";

async function fixture(actor: Actor, viaGroup: boolean) {
    const storage = new MemoryStorage();
    const files = new MemoryAttachmentStorage();
    const config = new ServerConfig();
    config.admins = [email("operator")];
    const server = new Server(config, storage, new StubMessenger(), undefined, [], files);
    const org = new Org();
    org.id = "org";
    org.directory.scim = Object.assign(new ScimSettings(), { secretToken: "test-token" });
    org.invites.push(Object.assign(new Invite(), { id: "invite", email: email("invitee") }));
    const accounts = new Map<string, Account>();
    for (const id of [...actors, "target"]) {
        if (id === "anonymous" || id === "operatorNormalSession") continue;
        const account = Object.assign(new Account(), { id, email: email(id) });
        accounts.set(id, account);
        await storage.save(account);
    }
    for (const [id, role] of Object.entries(members)) {
        const member = new OrgMember({
            accountId: id,
            email: email(id),
            role,
            status: id === "suspended" || id === "suspendedAdmin" ? OrgMemberStatus.Suspended : OrgMemberStatus.Active,
        });
        org.members.push(member);
        // Management privileges alone do not assign vault contents.
        if (id === "admin" || id === "unassigned") continue;
        const grant = { id: "shared", readonly: id === "reader" };
        if (viaGroup) {
            org.groups.push(
                new Group({ name: id, members: [{ email: member.email, accountId: id }], vaults: [grant] })
            );
        } else {
            member.vaults.push(grant);
        }
    }
    const vault = Object.assign(new Vault(), { id: "shared", name: "Shared", org: org.info, owner: "owner" });
    org.vaults.push({ id: vault.id, name: vault.name });
    await storage.save(org);
    await storage.save(vault);
    const file = new Attachment({ id: "file", vault: vault.id, size: 7 });
    await files.put(file);
    const personal = Object.assign(new Vault(), { id: "private", owner: "writer" });
    await storage.save(personal);
    await files.put(new Attachment({ id: file.id, vault: personal.id, size: 3 }));
    // Hold provisioning constant so that quota checks cannot mask role or assignment errors.
    const api = new Controller(
        server,
        actor === "anonymous"
            ? { id: "test" }
            : {
                  id: "test",
                  account: accounts.get(actor === "operatorNormalSession" ? "operator" : actor),
                  auth: new Auth(),
                  session: Object.assign(new Session(), { asAdmin: actor === "operator" }),
                  provisioning: new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] }),
              }
    );
    async function snapshot() {
        // Snapshot serialized values because MemoryStorage can share nested arrays with callers.
        return JSON.stringify([
            (await storage.get(Org, org.id)).toRaw(),
            (await storage.get(Vault, vault.id)).toRaw(),
            (await files.get(vault.id, file.id)).toRaw(),
            await files.getUsage(vault.id),
            (await storage.get(Vault, personal.id)).toRaw(),
            (await files.get(personal.id, file.id)).toRaw(),
            await files.getUsage(personal.id),
            await Promise.all([...accounts.keys()].map(async (id) => (await storage.get(Account, id)).toRaw())),
        ]);
    }
    return { api, storage, files, org: new Org().fromJSON(org.toJSON()), vault, personal, file, snapshot };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
function matrix(
    name: string,
    allowed: Actor[],
    exercise: (f: Fixture, actor: Actor) => Promise<void>,
    rejection: (actor: Actor) => ErrorCode = () => denied,
    viaGroup = false
) {
    suite(name, () => {
        for (const actor of actors) {
            const permit = allowed.includes(actor);
            test(`${permit ? "allows" : "denies"} ${actor}`, async () => {
                const f = await fixture(actor, viaGroup);
                if (permit) return exercise(f, actor);
                const before = await f.snapshot();
                await assert.rejects(exercise(f, actor), { code: actor === "anonymous" ? invalid : rejection(actor) });
                assert.equal(await f.snapshot(), before);
            });
        }
    });
}

suite("Server permission matrix", () => {
    let previous: ReturnType<typeof getPlatform>;
    beforeEach(() => {
        previous = getPlatform();
        setPlatform(new NodePlatform());
    });
    afterEach(() => setPlatform(previous));

    const managers: Actor[] = ["owner", "admin"];
    const writers: Actor[] = ["owner", "writer"];
    const readers: Actor[] = [...writers, "reader"];
    const adminError = (actor: Actor) => (actor === "operatorNormalSession" ? invalid : denied);
    matrix(
        "read another account",
        ["operator"],
        async ({ api }) => {
            assert.equal((await api.getAccount("target")).id, "target");
        },
        adminError
    );
    matrix(
        "read organization and filter directory credentials",
        [...memberIds, "operator"],
        async ({ api, org }, actor) => {
            const result = await api.getOrg(org.id);
            assert.equal(result.id, org.id);
            assert.equal(result.directory.scim?.secretToken, managers.includes(actor) ? "test-token" : undefined);
        },
        adminError
    );
    matrix(
        "read invitation",
        ["invitee", "owner"],
        async ({ api, org }) => {
            assert.equal((await api.getInvite(new GetInviteParams({ org: org.id, id: "invite" }))).id, "invite");
        },
        () => hidden
    );
    matrix("change a member role", ["owner"], async ({ api, org, storage }) => {
        org.getMember({ email: email("writer") })!.role = OrgRole.Admin;
        await api.updateOrg(org);
        assert.equal((await storage.get(Org, org.id)).getMember({ email: email("writer") })!.role, OrgRole.Admin);
    });
    matrix("create a group with vault access", managers, async ({ api, org, vault, storage }) => {
        org.groups.push(
            new Group({
                name: "Team",
                members: [{ email: email("unassigned"), accountId: "unassigned" }],
                vaults: [{ id: vault.id, readonly: true }],
            })
        );
        await api.updateOrg(org);
        const saved = await storage.get(Org, org.id);
        assert.equal(saved.canRead(vault, { email: email("unassigned") }), true);
        assert.equal(saved.canWrite(vault, { email: email("unassigned") }), false);
    });
    matrix(
        "read a private vault",
        ["writer"],
        async ({ api, personal }) => {
            assert.equal((await api.getVault(personal.id)).id, personal.id);
        },
        () => hidden
    );
    matrix("read a private attachment", ["writer"], async ({ api, personal, file }) => {
        const result = await api.getAttachment(new GetAttachmentParams({ vault: personal.id, id: file.id }));
        assert.equal(result.vault, personal.id);
    });
    matrix("delete a private attachment", ["writer"], async ({ api, personal, file, files }) => {
        await api.deleteAttachment(new DeleteAttachmentParams({ vault: personal.id, id: file.id }));
        await assert.rejects(files.get(personal.id, file.id), { code: hidden });
        assert.equal(await files.get(file.vault, file.id), file);
    });
    matrix("create a shared vault", managers, async ({ api, org, storage }) => {
        const created = await api.createVault(Object.assign(new Vault(), { name: "New", org: org.info }));
        assert.equal((await storage.get(Vault, created.id)).org?.id, org.id);
    });
    matrix("delete a shared vault and its files", managers, async ({ api, vault, storage, files }) => {
        await api.deleteVault(vault.id);
        await assert.rejects(storage.get(Vault, vault.id), { code: hidden });
        assert.equal(await files.getUsage(vault.id), 0);
    });

    for (const viaGroup of [false, true]) {
        suite(viaGroup ? "group assignment" : "direct assignment", () => {
            const vaultError = (actor: Actor) =>
                ["suspended", "suspendedAdmin", "reader"].includes(actor) ? denied : hidden;
            matrix(
                "read vault",
                readers,
                async ({ api, vault }) => {
                    assert.equal((await api.getVault(vault.id)).id, vault.id);
                },
                vaultError,
                viaGroup
            );
            matrix(
                "write vault",
                writers,
                async ({ api, vault, storage }) => {
                    const updated = await api.updateVault(vault);
                    assert.notEqual(updated.revision, vault.revision);
                    assert.equal((await storage.get(Vault, vault.id)).revision, updated.revision);
                },
                vaultError,
                viaGroup
            );
            matrix(
                "download attachment",
                readers,
                async ({ api, file }) => {
                    assert.equal(
                        (await api.getAttachment(new GetAttachmentParams({ id: file.id, vault: file.vault }))).id,
                        file.id
                    );
                },
                undefined,
                viaGroup
            );
            matrix(
                "upload attachment",
                writers,
                async ({ api, files, vault }) => {
                    const id = await api.createAttachment(new Attachment({ vault: vault.id, size: 8 }));
                    assert.equal((await files.get(vault.id, id)).size, 8);
                },
                undefined,
                viaGroup
            );
            matrix(
                "delete attachment",
                writers,
                async ({ api, file, files }) => {
                    await api.deleteAttachment(new DeleteAttachmentParams({ id: file.id, vault: file.vault }));
                    await assert.rejects(files.get(file.vault, file.id), { code: hidden });
                },
                undefined,
                viaGroup
            );
        });
    }
});
