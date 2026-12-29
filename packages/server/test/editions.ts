import { suite, test } from "mocha";
import { rejects } from "assert";
import { mock } from "node:test";
import { assert } from "chai";
import { Auth, AuthType } from "@padloc/core/src/auth";
import { Account } from "@padloc/core/src/account";
import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { Storable } from "@padloc/core/src/storage";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { Session } from "@padloc/core/src/session";
import { ErrorCode } from "@padloc/core/src/error";
import { BasicProvisioner, Provisioning, OrgProvisioning } from "@padloc/core/src/provisioning";
import { PadlocConfig } from "../src/config";
import { assertDirectorySyncDisabled } from "../src/directory";
import { validateCommunityConfig } from "../src/extensions";
import { init } from "../src/runtime";
import { PostgresConfig, PostgresStorage } from "../src/storage/postgres";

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
            "PL_DIRECTORY_SCIM_URL",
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
        const { server, controller, org } = await organizationController();
        assert.instanceOf(server.provisioner, BasicProvisioner);
        const account = await server.storage.get(Account, "owner");
        account.orgs = [org.info];
        await server.storage.save(account);
        // Existing provisioning records can still advertise directory sync.
        await server.storage.save(new OrgProvisioning({ orgId: org.id }));
        const params = { email: account.email, accountId: account.id };
        const policy = await server.provisioner.getProvisioning(params);
        assert.isFalse(policy.orgs[0].features.directorySync.disabled);
        controller.context.provisioning = await server.getProvisioning(params);
        const info = await controller.getAuthInfo();
        assert.deepEqual(info.serverCapabilities, ["passkeys"]);
        const features = info.provisioning.orgs[0].features;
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
        org.members[0].status = OrgMemberStatus.Suspended;
        await server.storage.save(org);
        await rejects(controller.getDirectorySettings(org.id), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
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

    test("account and Space reads use no directory storage in Community", async () => {
        const { controller, org, server } = await organizationController();
        const account = controller.context.account!;
        account.orgs = [org.info];
        const get = server.storage.get.bind(server.storage);
        const kinds: string[] = [];
        server.storage.get = async (cls, id) => {
            kinds.push((cls instanceof Storable ? cls : new cls()).kind);
            return get(cls, id);
        };
        assert.strictEqual(await controller.getAccount(), account);
        assert.equal((await controller.getOrg(org.id)).id, org.id);
        assert.deepEqual(kinds, ["org"]);
        assert.isFalse((await controller.getAuthInfo()).supportsDirectorySync);
        await rejects(controller.rotateDirectoryToken(org.id), { code: ErrorCode.NOT_SUPPORTED });
        await rejects(controller.disableDirectorySync(org.id), { code: ErrorCode.NOT_SUPPORTED });
    });

    test("the PostgreSQL check detects legacy sync without creating a directory table", async () => {
        const storage = new PostgresStorage(new PostgresConfig());
        const queried: string[] = [];
        mock.method(storage["schemaPool"], "query", async () => assert.fail("unexpected schema change"));
        mock.method(storage["_pool"], "query", async (sql: string, args: string[]) => {
            if (sql.includes("to_regclass")) {
                queried.push(args[0]);
                return { rows: [{ name: args[0] === "org" ? "org" : null }] };
            }
            assert.include(sql, "FROM org WHERE data->'directory'->>'syncProvider' = 'scim'");
            return { rows: [{ data: new Org().toRaw() }] };
        });
        try {
            await rejects(assertDirectorySyncDisabled(storage), /disable Directory Sync/);
            assert.deepEqual(queried, ["directoryconfig", "databasemigration", "org"]);
        } finally {
            mock.reset();
            await storage.close();
        }
    });

    test("retained records allow Community startup and are deleted with their Space", async () => {
        const { controller, org, server } = await organizationController();
        const { storage } = server;
        const records = ["directorydata", "directorylinks", "directoryactivity", "directoryrevision"].map(
            (kind) =>
                new (class extends Storable {
                    id = org.id;
                    get kind() {
                        return kind;
                    }
                })()
        );
        for (const record of records) await storage.save(record);
        await assertDirectorySyncDisabled(storage);
        await controller.deleteOrg(org.id);
        for (const record of records) await rejects(storage.get(record, org.id), { code: ErrorCode.NOT_FOUND });
    });
});
