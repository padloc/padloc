import { strict as assert } from "assert";
import { afterEach, beforeEach, suite, test } from "mocha";
import { Account } from "@padloc/core/src/account";
import { StartAuthRequestParams } from "@padloc/core/src/api";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { AccountStatus, Auth } from "@padloc/core/src/auth";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { Invite } from "@padloc/core/src/invite";
import { FailedLoginAttemptMessage, NewLoginMessage, StubMessenger } from "@padloc/core/src/messenger";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { DeviceInfo, getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Request } from "@padloc/core/src/transport";
import { NodePlatform } from "../src/platform/node";

suite("Recipient email language", () => {
    const previous = getPlatform();
    const email = "owner@example.test";
    let server: Server;
    let storage: MemoryStorage;
    let messenger: StubMessenger;
    let auth: Auth;
    let account: Account;
    beforeEach(async () => {
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        messenger = new StubMessenger();
        server = new Server(
            new ServerConfig(),
            storage,
            messenger,
            undefined,
            [new EmailAuthServer(messenger)],
            new MemoryAttachmentStorage()
        );
        account = Object.assign(new Account(), { email, id: "owner" });
        auth = new Auth(email);
        await auth.init();
        auth.account = account.id;
        auth.accountStatus = AccountStatus.Active;
        auth.emailLanguage = "en";
        await storage.save(account);
        await storage.save(auth);
    });
    afterEach(() => setPlatform(previous));

    test("verification follows the requesting device without changing the owner’s language", async () => {
        const api = server.makeController({ id: "verify", device: new DeviceInfo({ locale: "de-DE" }) });
        const response = await api.startAuthRequest(new StartAuthRequestParams({ email }));
        assert.equal(messenger.lastMessage(email)?.language, "de");
        assert.equal(response.data.subject, messenger.lastMessage(email)?.title);
        assert.equal((await storage.get(Auth, auth.id)).emailLanguage, "en");
    });

    test("remembers a signed-in device's language across requests", async () => {
        const device = new DeviceInfo({ locale: "de-CH" });
        const session = Object.assign(new Session(), {
            id: "session",
            account: account.id,
            key: new Uint8Array(32),
            created: new Date(),
            lastUsed: new Date(),
        });
        await storage.save(session);
        const api = server.makeController({ id: "session", device });
        const req = Object.assign(new Request(), { device, method: "getAccount", params: [] });
        await session.authenticate(req);
        await api.authenticate(req, api.context);
        assert.equal((await storage.get(Auth, auth.id)).emailLanguage, "de");
    });

    test("login alerts use the owner's language even when the requesting device differs", async () => {
        auth.emailLanguage = "de";
        const api = server.makeController({
            id: "login",
            device: new DeviceInfo({ locale: "en", description: "Safari" }),
        });
        for (const notification of [NewLoginMessage, FailedLoginAttemptMessage]) {
            await api["_sendLoginNotification"](auth, notification);
            const message = messenger.lastMessage(email);
            assert.equal(message?.language, "de");
            assert.match(message!.title, /Safari an einem unbekannten Standort/);
        }
    });

    test("invites prefer the recipient’s language and use the inviter’s for a new address", async () => {
        const org = Object.assign(new Org(), { id: "org", name: "Design" });
        org.members.push(
            new OrgMember({ accountId: account.id, email, role: OrgRole.Owner, status: OrgMemberStatus.Active })
        );
        await storage.save(org);
        const api = server.makeController({
            id: "invite",
            device: new DeviceInfo({ locale: "de-DE" }),
            account,
            auth,
            session: new Session(),
            provisioning: new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] }),
        });
        const recipient = new Auth("member@example.test");
        await recipient.init();
        recipient.accountStatus = AccountStatus.Active;
        recipient.emailLanguage = "en";
        await storage.save(recipient);
        for (const address of [recipient.email, "new@example.test"]) {
            org.invites.push(
                Object.assign(new Invite().fromRaw({ ...new Invite(address).toRaw(), org: org.info }), {
                    id: address,
                    invitedBy: { email, name: "Jo", accountId: account.id },
                    expires: new Date(Date.now() + 60000),
                })
            );
        }
        await api.updateOrg(org);
        assert.equal(messenger.lastMessage(recipient.email)?.language, "en");
        assert.equal(messenger.lastMessage("new@example.test")?.language, "de");
    });
});
