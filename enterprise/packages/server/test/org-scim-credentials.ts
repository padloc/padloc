import { strict as assert } from "assert";
import { IncomingMessage, ServerResponse } from "http";
import { suite, test, beforeEach, afterEach } from "mocha";
import { Account } from "@padloc/core/src/account";
import { ListParams } from "@padloc/core/src/api";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { Auth } from "@padloc/core/src/auth";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { ErrorCode } from "@padloc/core/src/error";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Org, OrgMember, OrgMemberStatus, OrgRole, ScimSettings } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Controller, Server } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { NodePlatform } from "@padloc/server/src/platform/node";
import { EnterpriseConfig } from "../src/config";
import { EnterpriseExtension } from "../src/services";
import { ScimServer, ScimServerConfig } from "../src/scim";

suite("Organization SCIM credentials", () => {
    const previousPlatform = getPlatform();
    const owner = new OrgMember({ accountId: "owner", email: "owner@example.com", role: OrgRole.Owner });
    const admin = new OrgMember({ email: "admin@example.com", role: OrgRole.Admin });
    const member = new OrgMember({ email: "member@example.com", vaults: [{ id: "vault", readonly: true }] });
    const suspendedMember = new OrgMember({
        email: "suspended@example.com",
        status: OrgMemberStatus.Suspended,
    });
    const suspendedAdmin = new OrgMember({
        email: "suspended-admin@example.com",
        role: OrgRole.Admin,
        status: OrgMemberStatus.Suspended,
    });
    const secret = new Uint8Array(16).fill(1);
    const scim = Object.assign(new ScimSettings(), {
        secret,
        secretToken: bytesToBase64(secret, true),
        url: "https://scim.example.com/org",
    });
    let storage: MemoryStorage;
    let server: Server;

    beforeEach(async () => {
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        const org = Object.assign(new Org(), {
            id: "org",
            members: [owner, admin, member, suspendedMember, suspendedAdmin],
        });
        org.directory.syncProvider = "scim";
        org.directory.scim = scim;
        await storage.save(org);
        const config = new EnterpriseConfig().fromEnv({
            PL_DIRECTORY_SCIM_URL: "https://scim.example.com",
        });
        config.server.admins = ["operator@example.com"];
        const services = await new EnterpriseExtension(config).initialize(storage, { dryRun: true });
        server = new Server(
            config.server,
            storage,
            new StubMessenger(),
            undefined,
            [],
            new MemoryAttachmentStorage(),
            undefined,
            undefined,
            undefined,
            undefined,
            services.directory
        );
    });

    afterEach(() => setPlatform(previousPlatform));

    function controller({ email, accountId }: { email: string; accountId?: string }, asAdmin = false) {
        return new Controller(server, {
            id: "request",
            account: Object.assign(new Account(), { id: accountId || email, email }),
            auth: new Auth(),
            session: Object.assign(new Session(), { asAdmin }),
            provisioning: new Provisioning({ orgs: [new OrgProvisioning({ orgId: "org" })] }),
        });
    }

    async function scimStatus(token?: string) {
        await storage.save(new OrgProvisioning({ orgId: "org" }));
        const request = {
            url: "/org/Users",
            headers: { authorization: token ? `Bearer ${token}` : undefined },
        };
        const response = { statusCode: 0, setHeader() {}, end() {} };
        const scimServer = new ScimServer(new ScimServerConfig(), storage);
        await scimServer["_handleScimGet"](request as IncomingMessage, response as unknown as ServerResponse);
        return response.statusCode;
    }

    test("a member cannot authenticate to SCIM with data from getOrg", async () => {
        const org = await controller(member).getOrg("org");
        assert.equal(await scimStatus(org.directory.scim?.secretToken), 400);
        assert.equal(await scimStatus(scim.secretToken), 200);
    });

    test("omits SCIM credentials from member responses while preserving directory sync settings", async () => {
        for (const caller of [member, suspendedMember, suspendedAdmin]) {
            const org = await controller(caller).getOrg("org");
            assert.equal(org.toRaw().directory.scim, undefined);
            assert.equal(org.directory.syncProvider, "scim");
        }
        assert.deepEqual((await storage.get(Org, "org")).directory.scim, scim);
    });

    test("omits credentials from server administrator reads outside the organization", async () => {
        const api = controller({ email: "operator@example.com" }, true);
        assert.equal((await api.getOrg("org")).directory.scim, undefined);
        const { items } = await api.listOrgs(new ListParams());
        assert.equal(items.length, 1);
        assert.equal(items[0].directory.scim, undefined);
    });

    test("omits credentials from a suspended admin's update response", async () => {
        const api = controller(suspendedAdmin);
        const org = await api.getOrg("org");
        const updated = await api.updateOrg(org);
        assert.equal(updated.directory.scim, undefined);
        assert.deepEqual((await storage.get(Org, org.id)).directory.scim, scim);
    });

    test("returns the configured credentials to the owner and admin", async () => {
        for (const caller of [owner, admin]) {
            assert.deepEqual((await controller(caller).getOrg("org")).directory.scim, scim);
        }
        await assert.rejects(controller({ email: "outsider@example.com" }).getOrg("org"), {
            code: ErrorCode.INSUFFICIENT_PERMISSIONS,
        });
    });

    test("preserves stored credentials and generates fresh ones when SCIM is re-enabled", async () => {
        await storage.save(Object.assign(new Account(), { id: owner.accountId, email: owner.email }));
        const api = controller(owner);
        let org = await api.getOrg("org");
        const supplied = Object.assign(new ScimSettings(), {
            secret: new Uint8Array(16).fill(2),
            secretToken: "client-token",
            url: "https://client.example.com",
        });
        org.directory.scim = supplied;
        org = await api.updateOrg(org);
        assert.deepEqual(org.directory.scim, scim);

        org.directory.syncProvider = "none";
        org = await api.updateOrg(org);
        assert.equal(org.directory.scim, undefined);

        org.directory.syncProvider = "scim";
        org.directory.scim = supplied;
        org = await api.updateOrg(org);
        assert.notDeepEqual(org.directory.scim!.secret, secret);
        assert.notDeepEqual(org.directory.scim!.secret, supplied.secret);
        assert.equal(org.directory.scim!.secretToken, bytesToBase64(org.directory.scim!.secret, true));
        assert.equal(org.directory.scim!.url, scim.url);
        assert.equal(await scimStatus(scim.secretToken), 401);
        assert.equal(await scimStatus(org.directory.scim!.secretToken), 200);
    });
});
