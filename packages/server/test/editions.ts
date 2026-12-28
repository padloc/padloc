import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { DirectoryConfig, ScimDirectory } from "../src/directory";
import { migrateDirectories } from "../src/directory-migration";
import { suite, test } from "mocha";
import { rejects } from "assert";
import { assert } from "chai";
import { Auth, AuthType } from "@padloc/core/src/auth";
import { Account } from "@padloc/core/src/account";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { Session } from "@padloc/core/src/session";
import { ErrorCode } from "@padloc/core/src/error";
import { BasicProvisioner, Provisioning, OrgProvisioning } from "@padloc/core/src/provisioning";
import { PadlocConfig } from "../src/config";
import { validateCommunityConfig } from "../src/extensions";
import { init } from "../src/runtime";

async function organizationController() {
    const config = new PadlocConfig();
    config.data.backend = "memory";
    config.attachments.backend = "memory";
    const server = await init(config, undefined, { dryRun: true });
    const account = new Account();
    account.id = "owner";
    account.email = "owner@example.test";
    await server.storage.save(account);
    const org = new Org();
    org.id = "org";
    org.members = [
        new OrgMember({
            id: account.id,
            accountId: account.id,
            email: account.email,
            role: OrgRole.Owner,
            status: OrgMemberStatus.Active,
        }),
    ];
    await server.storage.save(org);
    const controller = server.makeController({
        id: "test",
        account,
        auth: new Auth(),
        session: new Session(),
        provisioning: new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] }),
    });
    return { server, controller, org };
}

suite("Community edition capabilities", () => {
    test("accepts defaults and explicitly disabled legacy audit flags", () => {
        assert.doesNotThrow(() => validateCommunityConfig(new PadlocConfig(), {}));
        assert.doesNotThrow(() =>
            validateCommunityConfig(new PadlocConfig(), {
                PL_CHANGE_LOG_ENABLED: "false",
                PL_REQUEST_LOG_ENABLED: "FALSE",
                PL_PROVISIONING_BACKEND: "basic",
                PL_PROVISIONING_BASIC_DEFAULT_STATUS: "active",
            })
        );
    });

    test("rejects enterprise configuration rather than silently ignoring it", () => {
        for (const key of [
            "PL_DIRECTORY_SCIM_PORT",
            "PL_SERVER_SCIM_SERVER_URL",
            "PL_AUTH_OAUTH_CLIENT_ID",
            "PL_CHANGE_LOG_ENABLED",
            "PL_REQUEST_LOG_ENABLED",
            "PL_PROVISIONING_API_API_KEY",
            "PL_PROVISIONING_STRIPE_SECRET_KEY",
            "PL_PROVISIONING_CUSTOM_OPTION",
        ]) {
            assert.throws(() => validateCommunityConfig(new PadlocConfig(), { [key]: "true" }), /enterprise server/);
        }
        const config = new PadlocConfig();
        config.auth.types = [AuthType.Oauth];
        assert.throws(() => validateCommunityConfig(config, {}), /enterprise server/);
        config.auth.types = [AuthType.Email];
        for (const backend of ["api", "stripe", "oauth", "directory", "future-backend"]) {
            config.provisioning.backend = backend;
            assert.throws(() => validateCommunityConfig(config, {}), /enterprise server/);
        }
    });

    test("hides directory sync while preserving basic sharing capabilities", async () => {
        const { server, org } = await organizationController();
        assert.instanceOf(server.provisioner, BasicProvisioner);
        const account = await server.storage.get(Account, "owner");
        account.orgs = [org.info];
        await server.storage.save(account);
        // Existing provisioning records can still advertise directory sync.
        await server.storage.save(new OrgProvisioning({ orgId: org.id }));
        const result = await server.provisioner.getProvisioning({ email: account.email, accountId: account.id });
        const features = result.orgs[0].features;
        assert.isTrue(features.directorySync.disabled);
        assert.isTrue(features.directorySync.hidden);
        assert.isFalse(features.addMember.disabled);
        assert.isFalse(features.addGroup.disabled);
        assert.isFalse(features.addVault.disabled);
        // Availability is resolved for the response, without rewriting stored policy.
        const stored = await server.storage.get(OrgProvisioning, org.id);
        assert.isFalse(stored.features.directorySync.disabled);
        assert.isFalse(stored.features.directorySync.hidden);
    });

    test("rejects directory activation at the API boundary", async () => {
        const { controller, org, server } = await organizationController();
        try {
            await controller.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId: org.id }));
            assert.fail("Community directory activation should fail");
        } catch (error) {
            assert.equal(error.code, ErrorCode.NOT_SUPPORTED);
        }
        assert.isFalse((await controller.getDirectorySettings(org.id)).enabled);
        assert.isUndefined((await server.storage.get(Org, org.id)).toRaw().directory);
    });

    test("rolls back account summaries when a Space rename fails without directory sync", async () => {
        const { controller, org, server } = await organizationController();
        const { storage } = server;
        const owner = await storage.get(Account, "owner");
        owner.orgs = [org.info];
        await storage.save(owner);
        const save = storage.save.bind(storage);
        storage.save = async (record) => {
            if (record instanceof Org) {
                assert.equal((await storage.get(Account, owner.id)).orgs[0].name, "Renamed");
                throw new Error("Space write failed");
            }
            await save(record);
        };
        const renamed = await controller.getOrg(org.id);
        renamed.name = "Renamed";
        await rejects(controller.updateOrg(renamed), /Space write failed/);
        assert.equal((await storage.get(Account, owner.id)).orgs[0].name, org.name);
        assert.equal((await storage.get(Org, org.id)).name, org.name);
    });

    test("preserves existing sync during edits and permits revocation without disclosing credentials", async () => {
        const { controller, org, server } = await organizationController();
        const legacy = Object.assign(org, {
            directory: {
                syncProvider: "scim",
                syncMembers: true,
                syncGroups: false,
                scim: { secret: "AQID", url: "https://scim.example.test/org" },
            },
        });
        await server.storage.save(legacy);
        await server.storage.save(
            new OrgProvisioning({ orgId: org.id, metaData: { scim: { users: [{ id: "original" }], groups: [] } } })
        );
        await migrateDirectories(server.storage);
        const renamed = await controller.getOrg(org.id);
        renamed.name = "New name";
        await controller.updateOrg(renamed);
        assert.isFalse((await controller.getAuthInfo()).supportsDirectorySync);
        const settings = await controller.getDirectorySettings(org.id);
        assert.isTrue(settings.enabled);
        assert.isEmpty(settings.secretToken);
        assert.isFalse(settings.canRotate);
        await rejects(controller.rotateDirectoryToken(org.id), { code: ErrorCode.NOT_SUPPORTED });
        assert.isFalse(settings.syncGroups);
        assert.deepEqual((await server.storage.get(DirectoryConfig, org.id)).secret, new Uint8Array([1, 2, 3]));
        await controller.disableDirectorySync(org.id);
        assert.isFalse((await controller.getDirectorySettings(org.id)).enabled);
        assert.deepEqual((await server.storage.get(ScimDirectory, org.id)).users, [{ id: "original" }]);
    });
});
