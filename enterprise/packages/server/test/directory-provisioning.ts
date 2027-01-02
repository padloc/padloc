import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { strict as assert } from "assert";
import { IncomingMessage, ServerResponse } from "http";
import { suite, test } from "mocha";
import { Readable } from "stream";
import { ErrorCode } from "@padloc/core/src/error";
import { Org } from "@padloc/core/src/org";
import { AccountProvisioning, OrgProvisioning, ProvisioningStatus } from "@padloc/core/src/provisioning";
import { getIdFromEmail } from "@padloc/core/src/util";
import { init } from "@padloc/server/src/runtime";
import { EnterpriseController } from "../src/controller";
import { EnterpriseConfig } from "../src/config";
import { DirectoryProvisioner } from "../src/provisioning/directory";
import { ScimServer } from "../src/directory/scim/server";
import { EnterpriseExtension } from "../src/services";

suite("Directory provisioning scope", () => {
    const email = "member@example.test";
    const user = { userName: email, name: { formatted: "Member" }, active: true };
    const missing = { code: ErrorCode.NOT_FOUND };

    async function setup(orgId: string, trustedOrgIds?: string) {
        const config = new EnterpriseConfig().fromEnv({
            PL_PROVISIONING_BACKEND: "directory",
            ...(trustedOrgIds === undefined ? {} : { PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS: trustedOrgIds }),
        });
        config.data.backend = "memory";
        config.attachments.backend = "memory";
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const { storage } = server;
        const provisioner = server.provisioner as DirectoryProvisioner;
        const scim = provisioner.providers[0] as ScimServer;
        const org = new Org();
        org.id = orgId;
        const controller = server.makeController({ id: "directory-test" });
        assert.ok(controller instanceof EnterpriseController);
        const settings = await controller.directory.update!(new UpdateDirectorySettingsParams({ orgId }));
        await storage.save(org);
        await storage.save(new OrgProvisioning({ orgId }));

        // Use the real SCIM dispatcher and both subscribers without opening a network listener.
        async function send(method: string, id = "", body?: object) {
            const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []) as IncomingMessage;
            req.method = method;
            req.url = `/${orgId}/Users${id ? "/" + id : ""}`;
            req.headers = { authorization: `Bearer ${settings.secretToken}` };
            let result = "";
            const res = {
                statusCode: 0,
                setHeader() {},
                end(data?: string) {
                    result = data || "";
                },
            };
            await scim["_handleScimRequest"](req, res as unknown as ServerResponse);
            assert.equal(res.statusCode, method === "POST" ? 201 : method === "DELETE" ? 204 : 200, result);
            return result ? JSON.parse(result).id : undefined;
        }
        const accountId = await getIdFromEmail(email);
        return {
            storage,
            accountId,
            account: () => storage.get(AccountProvisioning, accountId),
            member: async () => (await storage.get(Org, orgId)).getMember({ email }),
            create: () => send("POST", "", user),
            suspend: (id: string) =>
                send("PATCH", id, { Operations: [{ op: "replace", path: "active", value: false }] }),
            remove: (id: string) => send("DELETE", id),
        };
    }

    for (const trusted of [undefined, "", "other,org-longer"]) {
        test(`keeps membership sync local when trusted IDs are ${JSON.stringify(trusted)}`, async () => {
            const { create, member, account, remove } = await setup("org", trusted);
            const id = await create();
            assert.ok(await member());
            await assert.rejects(account(), missing);
            await remove(id);
            assert.equal(await member(), undefined);
            await assert.rejects(account(), missing);
        });
    }

    test("untrusted events cannot change another account or delete its organization provisioning", async () => {
        const { storage, accountId, account, create, suspend, remove } = await setup("local", "trusted");
        const other = new OrgProvisioning({ orgId: "other" });
        await storage.save(other);
        const existing = new AccountProvisioning({
            id: accountId,
            email,
            orgs: [other.orgId],
            status: ProvisioningStatus.Suspended,
        });
        await storage.save(existing);
        const id = await create();
        assert.equal((await account()).status, ProvisioningStatus.Suspended);
        existing.status = ProvisioningStatus.Active;
        await storage.save(existing);
        await suspend(id);
        assert.equal((await account()).status, ProvisioningStatus.Active);
        await remove(id);
        assert.deepEqual((await account()).orgs, [other.orgId]);
        assert.equal((await storage.get(OrgProvisioning, other.orgId)).orgId, other.orgId);
    });

    test("explicitly trusted organizations can still manage instance-wide provisioning", async () => {
        const { create, suspend, remove, account } = await setup("trusted", "first, trusted ");
        const id = await create();
        assert.equal((await account()).status, ProvisioningStatus.Active);
        await suspend(id);
        assert.equal((await account()).status, ProvisioningStatus.Suspended);
        await remove(id);
        await assert.rejects(account(), missing);
    });
});
