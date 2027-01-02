import { strict as assert } from "node:assert";
import { afterEach, beforeEach, suite, test } from "mocha";
import { CompleteAuthRequestParams, StartAuthRequestParams } from "@padloc/core/src/api";
import { App } from "@padloc/core/src/app";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { AuthPurpose, AuthType } from "@padloc/core/src/auth";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { EmailAuthMessage, StubMessenger } from "@padloc/core/src/messenger";
import { getPlatform, setPlatform, StubPlatform } from "@padloc/core/src/platform";
import { BasicProvisioner } from "@padloc/core/src/provisioning";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { MemoryStorage } from "@padloc/core/src/storage";
import { DirectSender } from "@padloc/core/src/transport";
import { WebCryptoProvider } from "../../src/lib/crypto";

// Each client persists its own device state while sharing the same server.
class TestApp extends App {
    private readonly local = new MemoryStorage();
    get storage() {
        return this.local;
    }
    publish = () => {};
}

suite("App with Web Crypto", function () {
    this.timeout(30000);
    const previous = getPlatform();
    const email = "owner@example.test";
    const password = "test account password";
    let messenger: StubMessenger;
    let server: Server;

    beforeEach(() => {
        setPlatform(Object.assign(new StubPlatform(), { crypto: new WebCryptoProvider() }));
        messenger = new StubMessenger();
        const storage = new MemoryStorage();
        server = new Server(
            new ServerConfig(),
            storage,
            messenger,
            undefined,
            [new EmailAuthServer(messenger)],
            new MemoryAttachmentStorage(),
            new BasicProvisioner(storage)
        );
    });
    afterEach(() => setPlatform(previous));

    async function verify(app: App, email: string, purpose: AuthPurpose) {
        const { id, token } = await app.api.startAuthRequest(
            new StartAuthRequestParams({ email, purpose, type: AuthType.Email })
        );
        const message = messenger.lastMessage(email);
        assert.ok(message instanceof EmailAuthMessage);
        await app.api.completeAuthRequest(
            new CompleteAuthRequestParams({ email, id, data: { code: message.data.code } })
        );
        return token;
    }

    async function signup(email: string, name: string) {
        const app = new TestApp(new DirectSender(server));
        await app.load();
        await app.signup({ email, password, name, authToken: await verify(app, email, AuthPurpose.Signup) });
        return app;
    }

    test("restores personal items and Space identities after locking and signing in on another device", async () => {
        const app = await signup(email, "Owner");
        const vault = app.mainVault!;
        const item = await app.createItem({ name: "Personal item", vault });
        await app.syncVault(vault);
        const space = await app.createOrg("Example");
        const group = await app.createGroup(space, "Design", [{ email }], []);
        assert.ok(group.id);
        await app.lock();
        assert.ok(app.state.locked);
        assert.equal(app.getItem(item.id), null);
        await app.unlock(password);
        assert.equal(app.getItem(item.id)?.item.name, item.name);

        await app.logout();
        assert.equal(app.account, null);
        const other = new TestApp(new DirectSender(server));
        await other.load();
        await other.login({ email, password, authToken: await verify(other, email, AuthPurpose.Login) });
        assert.equal(other.mainVault?.id, vault.id);
        assert.equal(other.getItem(item.id)?.item.name, item.name);
        const restored = other.getOrg(space.id)!;
        assert.ok(restored.isOwner(other.account!));
        assert.equal(restored.getGroup("Design")?.id, group.id);
    });

    test("editing a renamed group never changes the group that reused its old name", async () => {
        const app = await signup(email, "Owner");
        const space = await app.createOrg("Example");
        const original = await app.createGroup(space, "Design", [{ email }], []);
        await app.updateGroup(space, original, { name: "Research" });
        const replacement = await app.createGroup(space, "Design", [{ email }], []);
        const edited = await app.updateGroup(space, original, { name: "Lab" });
        assert.equal(edited.id, original.id);
        assert.equal(edited.name, "Lab");
        assert.equal(app.getOrg(space.id)!.getGroup("Design")!.id, replacement.id);
    });

    test("invites a member and syncs simultaneous additions to a group vault", async () => {
        const owner = await signup(email, "Owner");
        const otherEmail = "member@example.test";
        const member = await signup(otherEmail, "Member");
        const space = await owner.createOrg("Example");
        const [invite] = await owner.createInvites(space, [otherEmail]);
        const received = await member.getInvite(space.id, invite.id);
        assert.ok(received && invite.secret);
        assert.ok(await member.acceptInvite(received, invite.secret));
        const accepted = await owner.getInvite(space.id, invite.id);
        assert.ok(accepted?.accepted);
        const confirmed = await owner.confirmInvite(accepted);
        assert.equal(confirmed.accountId, member.account!.id);
        assert.ok(confirmed.id);

        const group = await owner.createGroup(space, "Design", [{ email }, { email: otherEmail }], []);
        const vault = await owner.createVault("Shared", space, [], [{ name: group.name, readonly: false }]);
        await member.synchronize();
        assert.equal(member.getOrg(space.id)?.getMember({ email: otherEmail })?.id, confirmed.id);
        assert.ok(member.getVault(vault.id));
        const [first, second] = await Promise.all([
            owner.createItem({ name: "Owner item", vault }),
            member.createItem({ name: "Member item", vault }),
        ]);
        await Promise.all([owner.syncComplete, member.syncComplete]);
        await Promise.all([owner.syncVault(vault), member.syncVault(vault)]);
        assert.equal(member.getItem(first.id)?.item.name, first.name);
        assert.equal(owner.getItem(second.id)?.item.name, second.name);
    });
});
