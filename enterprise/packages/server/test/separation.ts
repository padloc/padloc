import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { suite, test } from "mocha";
import { assert } from "chai";
import { rejects } from "assert";
import { Account } from "@padloc/core/src/account";
import { Auth, AuthType } from "@padloc/core/src/auth";
import { Client } from "@padloc/core/src/client";
import { ErrorCode } from "@padloc/core/src/error";
import { DeviceInfo } from "@padloc/core/src/platform";
import { Controller, Server } from "@padloc/core/src/server";
import { EnterpriseController } from "../src/controller";
import { Session } from "@padloc/core/src/session";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { ChangeLogEntry } from "@padloc/core/src/logging";
import { DirectSender, Request } from "@padloc/core/src/transport";
import { DataStorageConfig, PadlocConfig } from "@padloc/server/src/config";
import { init } from "@padloc/server/src/runtime";
import { EnterpriseConfig } from "../src/config";
import { EnterpriseExtension } from "../src/services";
import { ScimServer } from "../src/directory/scim/server";
import { ScimDirectory } from "../src/directory/scim/data";
import { DirectorySync } from "../src/directory/sync";
import { DirectoryProvisioner } from "../src/provisioning/directory";
import { OauthProvisioner } from "../src/provisioning/oauth";
import { ApiProvisioner, ProvisioningEntry } from "../src/provisioning/api";
import { StripeProvisioner } from "../src/provisioning/stripe";
import { AccountProvisioning, OrgProvisioning } from "@padloc/core/src/provisioning";

function directoryFor(server: Server) {
    const controller = server.makeController({ id: "directory-test" });
    if (!(controller instanceof EnterpriseController)) throw Error("Enterprise controller expected");
    return controller.directory;
}

function memoryConfig<T extends PadlocConfig>(config: T): T {
    config.data.backend = "memory";
    config.attachments.backend = "memory";
    return config;
}

async function provisionOwner(server: Server) {
    // Exercise each backend's getProvisioning without refreshing external billing or OAuth data.
    if (server.provisioner instanceof StripeProvisioner) server.provisioner["_syncBilling"] = async () => {};
    const email = "owner@example.test";
    const account = Object.assign(new Account(), { id: "owner", email });
    const auth = new Auth(email);
    await auth.init();
    auth.account = account.id;
    const session = Object.assign(new Session(), {
        id: "session",
        account: account.id,
        key: new Uint8Array(32),
        created: new Date(),
    });
    auth.sessions.push(session.info);
    await server.storage.save(account);
    await server.storage.save(auth);
    await server.storage.save(session);

    const owner = { email, accountId: account.id };
    const allowed = new OrgProvisioning({ orgId: "allowed", owner });
    const upgrade = new OrgProvisioning({ orgId: "upgrade", owner });
    const hidden = new OrgProvisioning({ orgId: "hidden", owner });
    upgrade.features.directorySync.disabled = true;
    upgrade.features.directorySync.messageOwner = { type: "plain", content: "Upgrade this Space" };
    upgrade.features.directorySync.actionUrl = "https://example.test/upgrade";
    hidden.features.directorySync.disabled = hidden.features.directorySync.hidden = true;
    const orgs = [allowed, upgrade, hidden];
    const policy = new AccountProvisioning({
        id: auth.id,
        email,
        accountId: account.id,
        orgs: orgs.map((org) => org.id),
        metaData: { oauth: { lastSync: Date.now() } },
    });
    policy.features.quickUnlock.disabled = true;
    if (server.provisioner instanceof ApiProvisioner) {
        await server.storage.save(new ProvisioningEntry({ id: auth.id, account: policy, orgs }));
    } else {
        await server.storage.save(policy);
        for (const org of orgs) await server.storage.save(org);
    }
    for (const { id } of orgs) {
        const member = new OrgMember({ ...owner, role: OrgRole.Owner, status: OrgMemberStatus.Active });
        await server.storage.save(Object.assign(new Org(), { id, members: [member] }));
    }

    const client = new Client({ account, session, device: new DeviceInfo() }, new DirectSender(server));
    return { client, orgs, auth };
}

suite("Server edition separation", () => {
    test("enterprise config does not register settings on community config", () => {
        const env = {
            PL_AUTH_TYPES: "email,oauth",
            PL_AUTH_OAUTH_CLIENT_ID: "client",
            PL_AUTH_OAUTH_CLIENT_SECRET: "secret-value",
            PL_PROVISIONING_BACKEND: "oauth",
            PL_PROVISIONING_OAUTH_RESYNC_AFTER: "42",
            PL_PROVISIONING_API_API_KEY: "api-placeholder",
            PL_PROVISIONING_API_PORT: "4001",
            PL_PROVISIONING_STRIPE_SECRET_KEY: "stripe-placeholder",
            PL_DIRECTORY_SCIM_PORT: "6789",
            PL_CHANGE_LOG_ENABLED: "true",
            PL_LOGGING_BACKEND: "std",
            PL_LOGGING_SECONDARY_BACKEND: "betterstack",
            PL_LOGGING_BETTER_STACK_HOST: "test.betterstackdata.com",
            PL_LOGGING_BETTER_STACK_TOKEN: "better-stack-placeholder",
        };
        const enterprise = new EnterpriseConfig().fromEnv(env);
        const community = new PadlocConfig().fromEnv(env);
        assert.equal(enterprise.auth.oauth!.clientId, "client");
        assert.equal(enterprise.provisioning.oauth!.resyncAfter, 42);
        assert.equal(enterprise.provisioning.api!.port, 4001);
        assert.equal(enterprise.directory.scim.port, 6789);
        assert.isTrue(enterprise.changeLog.enabled);
        assert.equal(enterprise.logging.betterStack?.host, "test.betterstackdata.com");
        assert.notInclude(JSON.stringify(enterprise.toRaw()), "secret-value");
        assert.notInclude(JSON.stringify(enterprise.toRaw()), "api-placeholder");
        assert.notInclude(JSON.stringify(enterprise.toRaw()), "stripe-placeholder");
        assert.notInclude(JSON.stringify(enterprise.toRaw()), "better-stack-placeholder");
        assert.notProperty(community.auth, "oauth");
        assert.notProperty(community.provisioning, "oauth");
        assert.notProperty(community.provisioning, "api");
        assert.notProperty(community.provisioning, "stripe");
        assert.notProperty(community, "directory");
        assert.notProperty(community, "changeLog");
        assert.notProperty(community.logging, "betterStack");
        assert.isFalse(Object.keys(community.toEnv()).some((key) => key.startsWith("PL_DIRECTORY_")));
        const restored = new EnterpriseConfig().fromRaw(enterprise.toRaw());
        assert.instanceOf(restored, EnterpriseConfig);
        assert.equal(restored.directory.scim.port, 6789);
        assert.equal(restored.provisioning.oauth!.resyncAfter, 42);
    });

    test("selects Better Stack in enterprise and rejects it in the community runtime", async () => {
        const env = {
            PL_LOGGING_BACKEND: "std",
            PL_LOGGING_SECONDARY_BACKEND: "betterstack",
            PL_LOGGING_BETTER_STACK_HOST: "test.betterstackdata.com",
            PL_LOGGING_BETTER_STACK_TOKEN: "test-token",
        };
        const config = memoryConfig(new EnterpriseConfig().fromEnv(env));
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        assert.isFunction(server.logger.flush);
        await rejects(
            init(memoryConfig(new PadlocConfig().fromEnv(env)), undefined, { dryRun: true }),
            /enterprise server/
        );
    });

    test("community runtime has no enterprise services", async () => {
        const server = await init(memoryConfig(new PadlocConfig()), undefined, { dryRun: true });
        assert.strictEqual(server.makeController({ id: "community" }).constructor, Controller);
        assert.isUndefined(server.changeLogger);
        assert.isUndefined(server.requestLogger);
        assert.isFalse(server.authServers.some((auth) => auth.supportsType(AuthType.Oauth)));
    });

    test("both editions preserve configured GeoIP services and attribution during dry runs", async () => {
        for (const config of [new PadlocConfig(), new EnterpriseConfig()]) {
            for (const backend of ["maxmind", "dbip"] as const) {
                memoryConfig(config);
                config.geoip.backend = backend;
                config.geoip.attributionText = "Location provider";
                config.geoip.attributionUrl = "https://example.test/geoip";
                const extension = config instanceof EnterpriseConfig ? new EnterpriseExtension(config) : undefined;
                const server = await init(config, extension, { dryRun: true });
                assert.isDefined(server.geoip);
                assert.deepEqual(server.geoip!.attribution, {
                    text: "Location provider",
                    url: "https://example.test/geoip",
                });
                assert.isDefined(server.geoip!.getLocation);
            }
            config.geoip.enabled = false;
            const extension = config instanceof EnterpriseConfig ? new EnterpriseExtension(config) : undefined;
            const server = await init(config, extension, { dryRun: true });
            assert.isUndefined(server.geoip);
        }
    });

    for (const backend of ["basic", "api", "stripe", "directory", "oauth"] as const) {
        for (const available of [true, false]) {
            test(`${backend} provisioning respects Space policy ${
                available ? "with" : "without"
            } a directory provider`, async () => {
                const config = memoryConfig(
                    new EnterpriseConfig().fromEnv({
                        PL_PROVISIONING_BACKEND: backend,
                        PL_PROVISIONING_API_API_KEY: "api-placeholder",
                        PL_PROVISIONING_STRIPE_SECRET_KEY: "stripe-placeholder",
                        PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS: "allowed",
                        PL_AUTH_OAUTH_CLIENT_ID: "oauth-placeholder",
                        PL_DIRECTORY_PROVIDERS: available ? "scim" : "",
                    })
                );
                const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
                const { client, orgs, auth } = await provisionOwner(server);
                const [allowed, upgrade] = orgs;
                const info = await client.getAuthInfo();
                assert.deepEqual(info.serverCapabilities, available ? ["passkeys", "directorySync"] : ["passkeys"]);
                assert.equal(info.supportsDirectorySync, available);
                assert.isTrue(info.provisioning.account.features.quickUnlock.disabled);
                const [enabled, restricted, invisible] = info.provisioning.orgs.map((org) => org.features);
                assert.equal(enabled.directorySync.disabled, !available);
                assert.equal(enabled.directorySync.hidden, !available);
                assert.isFalse(enabled.addMember.disabled);
                assert.isTrue(restricted.directorySync.disabled);
                assert.equal(restricted.directorySync.hidden, !available);
                assert.deepEqual(restricted.directorySync.messageOwner, upgrade.features.directorySync.messageOwner);
                assert.equal(restricted.directorySync.actionUrl, upgrade.features.directorySync.actionUrl);
                assert.isTrue(invisible.directorySync.hidden && invisible.directorySync.disabled);

                const enable = (orgId: string) =>
                    client.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId }));
                await rejects(enable(upgrade.id), {
                    code: available ? ErrorCode.PROVISIONING_NOT_ALLOWED : ErrorCode.NOT_SUPPORTED,
                });
                if (available) assert.isTrue((await enable(allowed.id)).enabled);
                else await rejects(enable(allowed.id), { code: ErrorCode.NOT_SUPPORTED });

                const stored =
                    backend === "api"
                        ? (await server.storage.get(ProvisioningEntry, auth.id)).orgs
                        : await Promise.all(orgs.map((org) => server.storage.get(OrgProvisioning, org.id)));
                assert.deepEqual(
                    stored.map((org) => org.features.directorySync),
                    orgs.map((org) => org.features.directorySync)
                );
            });
        }
    }

    test("API and Stripe provisioning compose without starting listeners or contacting Stripe during dry runs", async () => {
        const originalApiInit = ApiProvisioner.prototype.init;
        const originalStripeInit = StripeProvisioner.prototype.init;
        const originalScimInit = ScimServer.prototype.init;
        let started = 0;
        ApiProvisioner.prototype.init = async () => {
            started++;
        };
        StripeProvisioner.prototype.init = async () => {
            started++;
        };
        ScimServer.prototype.init = async () => {};
        try {
            for (const backend of ["api", "stripe"] as const) {
                started = 0;
                const config = memoryConfig(
                    new EnterpriseConfig().fromEnv({
                        PL_PROVISIONING_BACKEND: backend,
                        PL_PROVISIONING_API_API_KEY: "api-placeholder",
                        PL_PROVISIONING_STRIPE_SECRET_KEY: "stripe-placeholder",
                    })
                );
                const extension = new EnterpriseExtension(config);
                const server = await init(config, extension, { dryRun: true });
                assert.instanceOf(server.provisioner, backend === "api" ? ApiProvisioner : StripeProvisioner);
                assert.equal(started, 0);

                const services = await extension.initialize(server.storage, { dryRun: false });
                assert.equal(started, 0);
                await services.onServerCreated!(server);
                assert.equal(started, 1);
            }
        } finally {
            ApiProvisioner.prototype.init = originalApiInit;
            StripeProvisioner.prototype.init = originalStripeInit;
            ScimServer.prototype.init = originalScimInit;
        }
    });

    test("API and Stripe provisioning require their configuration", async () => {
        for (const backend of ["api", "stripe"] as const) {
            const config = memoryConfig(new EnterpriseConfig().fromEnv({ PL_PROVISIONING_BACKEND: backend }));
            await init(config, new EnterpriseExtension(config), { dryRun: true }).then(
                () => assert.fail("Missing provisioner configuration should fail"),
                (error) =>
                    assert.match(
                        error.message,
                        backend === "api" ? /PL_PROVISIONING_API_API_KEY/ : /PL_PROVISIONING_STRIPE_SECRET_KEY/
                    )
            );
        }
    });

    test("enterprise dry run composes directory, OAuth and audit without opening a listener", async () => {
        const config = memoryConfig(
            new EnterpriseConfig().fromEnv({
                PL_AUTH_TYPES: "email,oauth",
                PL_AUTH_OAUTH_CLIENT_ID: "client",
                PL_PROVISIONING_BACKEND: "directory",
                PL_CHANGE_LOG_ENABLED: "true",
                PL_REQUEST_LOG_ENABLED: "true",
                PL_DIRECTORY_SCIM_URL: "https://directory.example.test/scim/",
            })
        );
        config.changeLog.storage = new DataStorageConfig({ backend: "memory" });
        config.requestLog.storage = new DataStorageConfig({ backend: "memory" });
        const original = ScimServer.prototype.init;
        ScimServer.prototype.init = async () => {
            throw new Error("Dry runs must not open a SCIM listener");
        };
        try {
            const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
            assert.instanceOf(server.provisioner, DirectoryProvisioner);
            assert.isTrue(server.authServers.some((auth) => auth.supportsType(AuthType.Oauth)));
            const directory = directoryFor(server);
            const org = new Org();
            org.id = "org";
            const params = new UpdateDirectorySettingsParams({ orgId: org.id });
            const settings = await directory.update!(params);
            assert.equal(settings.url, "https://directory.example.test/scim/org");
            assert.isNotEmpty(settings.secretToken);
            assert.equal((await directory.update!(params)).secretToken, settings.secretToken);

            const storage = server.changeLogger!.wrap(server.storage, { id: "test" });
            await storage.save(org);
            const roster = new ScimDirectory(org.id, [{ id: "user" }]);
            await storage.save(roster);
            await storage.delete(roster);
            assert.lengthOf(await server.changeLogger!.list(), 1);
            const request = new Request();
            request.method = "updateOrg";
            await server.requestLogger!.log(request, 10, { id: "test" });
            assert.lengthOf(await server.requestLogger!.list(), 1);
            request.method = "getOrg";
            await server.requestLogger!.log(request, 10, { id: "test" });
            assert.lengthOf(await server.requestLogger!.list(), 1);
        } finally {
            ScimServer.prototype.init = original;
        }
    });

    test("OAuth provisioning remains selectable through the enterprise entry point", async () => {
        const config = memoryConfig(
            new EnterpriseConfig().fromEnv({
                PL_AUTH_TYPES: "oauth",
                PL_AUTH_OAUTH_CLIENT_ID: "client",
                PL_PROVISIONING_BACKEND: "oauth",
            })
        );
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        assert.instanceOf(server.provisioner, OauthProvisioner);
    });

    test("directory synchronization still provisions organization membership", async () => {
        const config = memoryConfig(new EnterpriseConfig());
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const org = new Org();
        org.id = "org";
        await directoryFor(server).update!(new UpdateDirectorySettingsParams({ orgId: org.id }));
        org.members = [
            new OrgMember({ accountId: "owner", email: "owner@example.test", status: OrgMemberStatus.Active }),
        ];
        await server.storage.save(org);
        const sync = new DirectorySync(server.makeController({ id: "sync-test" }));
        await sync.userCreated({ email: "new@example.test", active: true }, org.id);
        const updated = await server.storage.get(Org, org.id);
        assert.isTrue(
            updated.members.some(
                (member) => member.email === "new@example.test" && member.status === OrgMemberStatus.Provisioned
            )
        );
    });

    test("member and group synchronization respect independent preferences and revocation", async () => {
        const config = memoryConfig(new EnterpriseConfig());
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const org = Object.assign(new Org(), { id: "prefs" });
        await server.storage.save(org);
        const sync = new DirectorySync(server.makeController({ id: "prefs-test" }));
        const directory = directoryFor(server);
        const user = { email: "person@example.test", active: true };
        const group = { name: "Team", members: [] };
        await directory.update!(new UpdateDirectorySettingsParams({ orgId: org.id, syncMembers: false }));
        await sync.userCreated(user, org.id);
        await sync.groupCreated(group, org.id);
        const groupsOnly = await server.storage.get(Org, org.id);
        assert.isEmpty(groupsOnly.members);
        assert.equal(groupsOnly.groups[0].name, group.name);
        await directory.update!(new UpdateDirectorySettingsParams({ orgId: org.id, syncGroups: false }));
        await sync.userCreated(user, org.id);
        await sync.groupDeleted(group, org.id);
        await directory.disable(org.id);
        await sync.userDeleted(user, org.id);
        const disabled = await server.storage.get(Org, org.id);
        assert.equal(disabled.members[0].email, user.email);
        assert.equal(disabled.groups[0].name, group.name);
    });

    test("legacy update requests cannot copy credentials into audit logs", async () => {
        const config = memoryConfig(new EnterpriseConfig());
        config.requestLog.enabled = true;
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const request = Object.assign(new Request(), {
            method: "updateOrg",
            params: [{ ...new Org().toRaw(), directory: { scim: { secretToken: "legacy-token" } } }],
        });
        await server.handle(request);
        const [logged] = await server.requestLogger!.list();
        assert.equal(logged.request.method, "updateOrg");
        assert.notInclude(logged.toJSON(), "legacy-token");
        assert.include(request.toJSON(), "legacy-token");
    });

    test("disabled audit capture keeps historical entries readable", async () => {
        const config = memoryConfig(new EnterpriseConfig());
        const server = await init(config, new EnterpriseExtension(config), { dryRun: true });
        const historical = new ChangeLogEntry({ id: "historical" }, "create", undefined, new Org());
        await server.storage.save(historical);
        assert.equal((await server.changeLogger!.list())[0].id, historical.id);
        const storage = server.changeLogger!.wrap(server.storage, { id: "new-request" });
        const org = new Org();
        org.id = "new-org";
        await storage.save(org);
        assert.equal((await server.storage.get(ChangeLogEntry, historical.id)).context.id, "historical");
        assert.isUndefined((await server.changeLogger!.list()).find((entry) => entry.context?.id === "new-request"));
    });
});
