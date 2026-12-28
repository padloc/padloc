import { strict as assert } from "assert";
import { suite, test, afterEach } from "mocha";
import { Account, UnlockedAccount } from "@padloc/core/src/account";
import { AuthInfo } from "@padloc/core/src/api";
import { App, AppState } from "@padloc/core/src/app";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { Auth } from "@padloc/core/src/auth";
import { VaultItemCollection } from "@padloc/core/src/collection";
import { RSAEncryptionParams, AESEncryptionParams } from "@padloc/core/src/crypto";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { AuditType, Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Org, OrgMemberStatus } from "@padloc/core/src/org";
import { savePasskey } from "@padloc/core/src/passkeys/items";
import { Passkey } from "@padloc/core/src/passkey";
import { DeviceInfo, getPlatform, setPlatform } from "@padloc/core/src/platform";
import { OrgProvisioning, Provisioning } from "@padloc/core/src/provisioning";
import { Controller, Server, ServerConfig } from "@padloc/core/src/server";
import { Session } from "@padloc/core/src/session";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Request } from "@padloc/core/src/transport";
import { Vault } from "@padloc/core/src/vault";
import { NodePlatform } from "../src/platform/node";

function gate() {
    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const hold = new Promise<void>((resolve) => (release = resolve));
    return {
        hold,
        reached,
        release,
        wait: async () => {
            entered();
            await hold;
        },
    };
}

async function fixture() {
    const local = new MemoryStorage();
    const remote = new MemoryStorage();
    const platform = new NodePlatform();
    platform.storage = local;
    setPlatform(platform);

    const account = Object.assign(new Account(), { id: "account", email: "fixture@example.test", name: "Fixture" });
    account.mainVault = { id: "private", name: "Private", revision: "private-initial" };
    await account.initialize("synthetic password");
    const masterKey = account.masterKey!;
    const org = Object.assign(new Org(), { id: "org", name: "Fixture organization", revision: "org-initial" });
    await org.initialize(account);
    org.vaults.push({ id: "shared", name: "Shared", revision: "shared-initial" });
    org.getMember(account)!.vaults.push({ id: "shared", readonly: false });
    account.orgs.push(org.info);
    await Promise.all([remote.save(account), remote.save(org)]);

    const attachments = new MemoryAttachmentStorage();
    const server = new Server(new ServerConfig(), remote, new StubMessenger(), undefined, [], attachments);
    const provisioning = new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] });
    const controller = async (id = account.id) =>
        new Controller(server, {
            id: "request",
            account: await remote.get(Account, id),
            auth: new Auth(),
            session: new Session(),
            provisioning,
        });
    const updateVault = async (raw: any) => {
        const request = new Request();
        request.method = "updateVault";
        request.params = [raw];
        request.device = Object.assign(new DeviceInfo(), { appVersion: "4.3.1" });
        return new Vault().fromRaw(await (await controller()).process(request));
    };
    const api = {
        getAccount: async () => (await controller()).getAccount(),
        updateAccount: async (account: Account) => (await controller()).updateAccount(account),
        getAuthInfo: async () => (await controller()).getAuthInfo(),
        getOrg: async (id: string) => (await controller()).getOrg(id),
        updateOrg: async (org: Org) => (await controller()).updateOrg(org),
        getVault: async (id: string) => (await controller()).getVault(id),
        updateVault: (vault: Vault) => updateVault(vault.toRaw()),
    };

    const app = new App({
        send: async () => {
            throw new Error("Unexpected transport request");
        },
    });
    (app as any).api = api;
    await app.load(false);
    const vaults: Vault[] = [];
    for (const [id, organization] of [
        ["private", undefined],
        ["shared", org.info],
    ] as const) {
        const vault = Object.assign(new Vault(), {
            id,
            owner: account.id,
            org: organization,
            revision: `${id}-initial`,
        });
        await vault.unlock(account as UnlockedAccount);
        vault.items.update(new VaultItem({ id: `item-${id}`, name: "Initial item" }));
        vault.items.clearChanges();
        await vault.commit();
        await remote.save(vault);
        vaults.push(vault);
    }
    app.setState({ account, orgs: [org], vaults, authInfo: await api.getAuthInfo() });
    await app.save();

    const secondClient = async () => {
        const second = new App({
            send: async () => {
                throw new Error("Unexpected transport request");
            },
        });
        (second as any).api = { ...api };
        second.state.id = "second-app-state";
        await second.load(false);
        // Start from the same encrypted state without sharing live vault objects.
        const state = new AppState().fromJSON(app.state.toJSON());
        second.setState({ authInfo: state.authInfo, account: state.account, orgs: state.orgs, vaults: state.vaults });
        await second.unlockWithMasterKey(masterKey, false);
        await second.save();
        return second;
    };

    const restart = async () => {
        const fresh = new App({
            send: async () => {
                throw new Error("Unexpected transport request");
            },
        });
        (fresh as any).api = api;
        await fresh.load(false);
        await fresh.fetchAccount();
        await fresh.unlockWithMasterKey(masterKey, false);
        return fresh;
    };
    const edit = async (id: string, name: string) => {
        const item = app.getItem(`item-${id}`)!.item;
        await app.updateItem(item, { name }, true, false);
    };
    const remoteItem = async (id: string) => {
        const vault = await remote.get(Vault, id);
        const reader = await remote.get(Account, account.id);
        await reader.unlockWithMasterKey(masterKey);
        await vault.unlock(reader as UnlockedAccount);
        return vault.items.get(`item-${id}`)!;
    };
    return { app, local, remote, platform, api, controller, edit, restart, remoteItem, secondClient, updateVault };
}

suite("Vault sync integrity", () => {
    const previousPlatform = getPlatform();
    afterEach(() => setPlatform(previousPlatform));

    test("syncs ordinary vaults with servers that omit capabilities", async () => {
        const { app, api, secondClient } = await fixture();
        api.getAuthInfo = async () => new AuthInfo().fromRaw({ version: "4.0.0" });
        await app.fetchAuthInfo();
        assert.equal(app.authInfo?.supportsPasskeys, false);
        const vault = app.mainVault!;
        vault.items.update(new VaultItem({ id: "ordinary", name: "Ordinary" }));
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const other = await secondClient();
        await other.syncVault({ id: vault.id });
        assert.equal(other.mainVault!.items.get("ordinary")?.name, "Ordinary");
    });

    test("blocks protected uploads after cached capabilities lose passkey support", async () => {
        const { app, api } = await fixture();
        assert.equal(app.authInfo?.supportsPasskeys, true);
        api.getAuthInfo = async () => new AuthInfo().fromRaw({ version: "4.0.0" });
        await app.fetchAuthInfo();
        const vault = app.mainVault!;
        vault.items.update(new VaultItem({ id: "login", passkeys: [new Passkey({ credentialId: "new" })] }));
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        assert.equal(app.mainVault!.error?.code, ErrorCode.UNSUPPORTED_VERSION);
        assert.ok(app.mainVault!.items.hasChanges);
        assert.equal((await api.getVault(vault.id)).requiresPasskeySupport, false);
    });

    test("registration confirms sync and preserves the backup state of existing credentials", async () => {
        const { app, secondClient, api } = await fixture();
        const second = await secondClient();
        const key = new Passkey({ credentialId: "first", rpId: "example.test", userName: "alex" });
        const vaultId = "private";
        const saved = await savePasskey(app, key, { vaultId, name: "Example", origin: "https://example.test" });
        const target = { vaultId, itemId: saved.id };
        assert.equal(saved.name, "Example");
        await savePasskey(app, new Passkey({ ...key, credentialId: "second" }), target);
        await second.syncVault({ id: vaultId });
        const items = second.mainVault!.items;
        assert.deepEqual(
            items.get(saved.id)?.passkeys.map((k) => k.credentialId),
            ["second", "first"]
        );
        assert.ok(items.isPasskeySynced(saved.id, "first"));
        items.addPasskey(saved.id, new Passkey({ ...key, credentialId: "pending" }));
        assert.ok(items.isPasskeySynced(saved.id, "first"));
        assert.equal(items.isPasskeySynced(saved.id, "pending"), false);
        api.updateVault = async () => {
            throw new Err(ErrorCode.FAILED_CONNECTION);
        };
        await assert.rejects(savePasskey(app, new Passkey({ ...key, credentialId: "offline" }), target));
        assert.deepEqual(
            app.mainVault!.items.get(saved.id)?.passkeys.map((k) => k.credentialId),
            ["second", "first"]
        );
    });

    test("syncs passkeys across clients and rejects writes from clients without passkey support", async () => {
        const { app, api, secondClient, updateVault } = await fixture();
        const second = await secondClient();
        let authRequests = 0;
        const getAuthInfo = api.getAuthInfo;
        api.getAuthInfo = async () => {
            authRequests++;
            return getAuthInfo();
        };
        const vault = app.mainVault!;
        assert.equal(vault.toRaw().version, "4.0.0");
        assert.equal(new VaultItem().toRaw().version, "4.0.0");
        const passkey = new Passkey({ credentialId: "test-credential", rpId: "example.test", privateKey: "test-key" });
        const item = new VaultItem({ id: "passkey", passkeys: [passkey] });
        vault.items.update(item);
        await app.saveVault(vault);
        assert.equal(vault.toRaw().version, "4.0.0");
        await app.syncVault({ id: vault.id });
        assert.equal(authRequests, 0, "protected uploads should use cached capabilities");
        const encrypted = await api.getVault(vault.id);
        assert.equal(encrypted.requiresPasskeySupport, true);
        assert.equal(encrypted.toJSON().includes(passkey.privateKey), false);
        const { requiresPasskeySupport: _requiresPasskeySupport, ...legacyUpdate } = encrypted.toRaw("4.3.1");
        assert.equal(legacyUpdate.version, "4.0.0");
        await assert.rejects(updateVault(legacyUpdate), {
            code: ErrorCode.UNSUPPORTED_VERSION,
            message:
                "This vault contains passkeys, which require a newer version of Padloc. Please update Padloc on this device to sync your changes.",
        });
        await second.syncVault({ id: vault.id });
        assert.deepEqual(second.mainVault!.items.get(item.id)?.passkeys, [passkey]);
        await second.updateItem(second.mainVault!.items.get(item.id)!, { name: "Renamed" });
        await app.syncVault({ id: vault.id });
        assert.equal(app.mainVault!.items.get(item.id)?.name, "Renamed");
        assert.deepEqual(app.mainVault!.items.get(item.id)?.passkeys, [passkey]);
    });

    test("preserves multiple passkeys and their order through encrypted sync", async () => {
        const { app, secondClient } = await fixture();
        const first = new Passkey({
            credentialId: "first",
            userName: "Anna",
            rpId: "example.test",
            privateKey: "key1",
        });
        const next = new Passkey({ credentialId: "second", userName: "Jo", rpId: "example.test", privateKey: "key2" });
        const login = new VaultItem({ id: "login", name: "Login", passkeys: [first] });
        assert.equal(login.toRaw().version, "4.0.0");
        const vault = app.mainVault!;
        vault.items.update(login);
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const other = await secondClient();
        const existing = app.getItem(login.id)!.item;
        const updated = existing.updated;
        assert.ok(vault.items.addPasskey(login.id, next));
        assert.equal(vault.items.addPasskey(login.id, next), false);
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        await other.syncVault({ id: vault.id });
        const synced = other.getItem(login.id)!.item;
        assert.deepEqual(synced.passkeys, [next, first]);
        assert.deepEqual(synced.updated, updated);
        assert.equal(synced.history.length, 0);
        const item = app.getItem(login.id)!.item;
        await app.updateItem(item, { passkeyOrder: [first.credentialId, next.credentialId] });
        await other.syncVault({ id: vault.id });
        const reordered = other.getItem(login.id)!.item;
        assert.deepEqual(reordered.passkeys, [item.passkeys[1], item.passkeys[0]]);
        assert.equal(reordered.history.length, 0);
        await app.updateItem(app.getItem(login.id)!.item, { removePasskeys: new Set([first.credentialId]) });
        await other.syncVault({ id: vault.id });
        assert.deepEqual(other.getItem(login.id)!.item.passkeys, [item.passkeys[0]]);
    });

    test("counts items with passkeys once until the last passkey is removed", async () => {
        const { app } = await fixture();
        const items = app.mainVault!.items;
        const id = "item-private";
        assert.equal(app.count.passkeys, 0);
        items.addPasskey(id, new Passkey({ credentialId: "first" }));
        items.addPasskey(id, new Passkey({ credentialId: "second" }));
        assert.equal(app.count.passkeys, 1);
        await app.updateItem(items.get(id)!, { removePasskeys: new Set(["first"]) }, false);
        assert.equal(app.count.passkeys, 1);
        await app.updateItem(items.get(id)!, { removePasskeys: new Set(["second"]) }, false);
        assert.equal(app.count.passkeys, 0);
    });

    test("attaching to a password item preserves existing data and rejects missing destinations", async () => {
        const { app, secondClient } = await fixture();
        const vault = app.mainVault!;
        const id = "item-private";
        await app.updateItem(vault.items.get(id)!, {
            fields: [new Field({ type: FieldType.Password, value: "unchanged" })],
            tags: ["example"],
        });
        const before = app.getItem(id)!.item.clone();
        const key = new Passkey({ credentialId: "first", rpId: "example.test" });
        assert.equal(vault.items.addPasskey("missing", key), false);
        assert.ok(vault.items.addPasskey(id, key));
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const other = await secondClient();
        const item = other.getItem(id)!.item;
        before.passkeys = [key];
        assert.deepEqual(item, before);
    });

    test("keeps multiple pending passkeys first without disturbing a synced reorder", () => {
        const [a, b, c, d] = ["a", "b", "c", "d"].map((credentialId) => new Passkey({ credentialId }));
        const local = new VaultItemCollection([new VaultItem({ id: "login", passkeys: [a, b] })]);
        local.addPasskey("login", c);
        local.addPasskey("login", d);
        assert.deepEqual(local.get("login")!.passkeys, [d, c, a, b]);
        local.merge(new VaultItemCollection([new VaultItem({ id: "login", passkeys: [b, a] })]));
        assert.deepEqual(local.get("login")!.passkeys, [d, c, b, a]);
    });

    test("merges reordered passkeys with concurrent additions and deletion", () => {
        const [a, b, c, d] = ["a", "b", "c", "d"].map((credentialId) => new Passkey({ credentialId }));
        const login = (...passkeys: Passkey[]) => new VaultItem({ id: "login", passkeys });
        const local = new VaultItemCollection([login(a, b, c)]);
        const remote = local.clone();
        local.update(login(c, b, a));
        remote.update(login(d, a, c));
        remote.clearChanges();
        local.merge(remote);
        const keys = local.get("login")!.passkeys;
        assert.deepEqual(
            keys.map((key) => key.credentialId),
            ["d", "c", "a"]
        );
    });

    test("concurrent passkey additions preserve field edits and do not restore a deleted credential", () => {
        const original = new Passkey({ credentialId: "original" });
        const local = new VaultItemCollection([new VaultItem({ id: "login", name: "Before", passkeys: [original] })]);
        const remote = local.clone();
        local.addPasskey("login", new Passkey({ credentialId: "left" }));
        remote.update(
            new VaultItem({ id: "login", name: "After", passkeys: [new Passkey({ credentialId: "right" })] })
        );
        remote.clearChanges();
        const restored = local.clone();
        restored.merge(remote);
        assert.equal(restored.get("login")!.name, "After");
        assert.deepEqual(
            restored.get("login")!.passkeys.map((p) => p.credentialId),
            ["left", "right"]
        );
        assert.ok(restored.hasChanges);
    });

    test("merges encrypted item and passkey usage across offline devices without vault edits", async () => {
        const { app, secondClient, restart, api } = await fixture();
        const item = app.getItem("item-private")!.item;
        const key = new Passkey({ credentialId: "credential" });
        app.mainVault!.items.addPasskey(item.id, key);
        await app.saveVault(app.mainVault!);
        await app.syncVault({ id: "private" });
        const second = await secondClient();
        const before = app.getItem(item.id)!.item.toJSON();
        const revision = app.mainVault!.revision;
        const early = new Date(1000),
            late = new Date(2000);
        await app.updateLastUsed(app.getItem(item.id)!.item, key.credentialId, late);
        const fresh = await restart();
        assert.deepEqual(fresh.account!.passkeyLastUsed.get(key.credentialId), late);
        await second.updateLastUsed(second.getItem(item.id)!.item, key.credentialId, early);
        await second.updateLastUsed(second.getItem("item-shared")!.item, undefined, late);
        await fresh.syncAccount();
        await second.syncAccount();
        await fresh.syncAccount();
        for (const client of [fresh, second]) {
            assert.deepEqual(client.account!.passkeyLastUsed.get(key.credentialId), late);
            assert.deepEqual(client.account!.itemLastUsed.get(item.id), late);
            assert.deepEqual(client.account!.itemLastUsed.get("item-shared"), late);
            assert.equal(client.getItem(item.id)!.item.toJSON(), before);
            assert.equal(client.mainVault!.items.hasChanges, false);
            assert.equal(client.state.toJSON().includes("credential"), false);
        }
        assert.equal((await api.getVault("private")).revision, revision);
        assert.equal((await api.getAccount()).toJSON().includes("item-private"), false);
        await fresh.lock();
        assert.equal(fresh.account!.passkeyLastUsed.size, 0);
        assert.equal(fresh.account!.itemLastUsed.size, 0);
    });

    test("restores pending changes saved under the previous usage-only state keys", async () => {
        const { app, secondClient } = await fixture();
        const second = await secondClient();
        const used = new Date(5000);
        await app.updateLastUsed(app.getItem("item-private")!.item, undefined, used);
        await app.lock();

        const { accountChangesPending, pendingAccount, ...raw } = app.state.toRaw();
        const beforeRefresh = new AppState().fromRaw({ ...raw, usagePending: accountChangesPending });
        assert.equal(beforeRefresh.accountChangesPending, true);

        const afterRefresh = new AppState().fromRaw({
            ...raw,
            account: second.account!.toRaw(),
            usagePending: false,
            pendingUsageAccount: raw.account,
        });
        assert.equal(afterRefresh.pendingAccount?.locked, true);
        app.setState({
            account: afterRefresh.account,
            pendingAccount: afterRefresh.pendingAccount,
            accountChangesPending: afterRefresh.accountChangesPending,
        });
        await app.unlockWithMasterKey(second.account!.masterKey!, false);
        assert.deepEqual(app.account!.itemLastUsed.get("item-private"), used);
        assert.equal(app.state.pendingAccount, null);
    });

    test("a locked refresh keeps offline usage encrypted and uses the latest account for unlock", async () => {
        const { app, secondClient, api } = await fixture();
        const second = await secondClient();
        const used = new Date(5000);
        await app.updateLastUsed(app.getItem("item-private")!.item, undefined, used);
        assert.equal(app.state.accountChangesPending, true);
        await app.lock();
        await second.toggleFavorite("item-shared", true);
        await app.fetchAccount();
        assert.equal(app.account!.revision, (await api.getAccount()).revision);
        assert.equal(app.state.accountChangesPending, false);
        assert.equal(app.state.pendingAccount?.locked, true);
        await app.fetchAccount();
        assert.equal(app.state.toJSON().includes(used.toISOString()), false);
        await app.unlockWithMasterKey(second.account!.masterKey!, false);
        assert.equal(app.state.pendingAccount, null);
        assert.equal(app.state.accountChangesPending, true);
        assert.ok(app.account!.favorites.has("item-shared"));
        assert.deepEqual(app.account!.itemLastUsed.get("item-private"), used);
        await app.syncAccount();
        assert.equal(app.state.accountChangesPending, false);
        await second.syncAccount();
        assert.deepEqual(second.account!.itemLastUsed.get("item-private"), used);
    });

    test("imports local usage once and retries concurrent account updates", async () => {
        const { app, secondClient, restart } = await fixture();
        const used = new Date(1234);
        app.state.lastUsed.set("item-private", used);
        await app.save();
        const fresh = await restart();
        assert.equal(fresh.state.lastUsed.size, 0);
        assert.equal(fresh.account!.passkeyLastUsed.size, 0);
        const second = await secondClient();
        await fresh.syncAccount();
        await second.toggleFavorite("item-shared", true);
        await fresh.syncAccount();
        assert.ok(fresh.account!.favorites.has("item-shared"));
        assert.deepEqual(second.account!.itemLastUsed.get("item-private"), used);
    });

    async function sharedVaultFixture({ readOnly }: { readOnly: boolean }) {
        const { app, remote, controller, api } = await fixture();
        const org = app.getOrg("org")!;
        const member = Object.assign(new Account(), { id: "member", email: "member@example.test", name: "Member" });
        await member.initialize("member password");
        member.orgs.push(org.info);
        await org.addOrUpdateMember({
            accountId: member.id,
            email: member.email,
            name: member.name,
            publicKey: member.publicKey,
            orgSignature: await member.signOrg({ id: org.id, publicKey: org.publicKey! }),
        });
        org.getMember(member)!.vaults.push({ id: "shared", readonly: readOnly });
        await remote.save(member);
        await remote.save(org);
        const vault = app.getVault("shared")!;
        const asMember = () => controller(member.id);
        const device = async (id: string) => {
            const client = new App({
                send: async () => {
                    throw new Error("Unexpected request");
                },
            });
            client.state.id = id;
            await client.load(false);
            (client as any).api = {
                getAccount: async () => (await asMember()).getAccount(),
                updateAccount: async (account: Account) => (await asMember()).updateAccount(account),
                getVault: async () => (await asMember()).getVault(vault.id),
                updateVault: async (updated: Vault) => (await asMember()).updateVault(updated),
            };
            client.setState({
                account: await remote.get(Account, member.id),
                orgs: [await remote.get(Org, org.id)],
                authInfo: await (await asMember()).getAuthInfo(),
            });
            await client.unlockWithMasterKey(member.masterKey!, false);
            await client.syncVault({ id: vault.id });
            return client;
        };
        return { app, vault, member, device, asMember, api };
    }

    test("vault keys, ownership transfers and rotations use account IDs independently of membership IDs", async () => {
        const { app, vault, member, device } = await sharedVaultFixture({ readOnly: false });
        const owner = app.account as UnlockedAccount;
        const space = app.getOrg("org")!;
        const ids = space.members.map((m) => m.id);
        assert.ok(ids.every((id) => id && id !== owner.id && id !== member.id));
        await app.syncVault({ id: vault.id });
        const shared = app.getVault(vault.id)!;
        assert.deepEqual(new Set(shared.accessors.map((a) => a.id)), new Set([owner.id, member.id]));
        assert.ok((await device("member-reader")).getItem("item-shared"));

        await space.makeOwner(member);
        assert.deepEqual(
            space.members.map((m) => m.id),
            ids
        );
        assert.deepEqual(
            space.accessors.map((a) => a.id),
            [member.id]
        );
        const transferred = new Org().fromJSON(space.toJSON());
        await assert.rejects(transferred.unlock(owner), { code: ErrorCode.MISSING_ACCESS });
        await transferred.unlock(member as UnlockedAccount);
        await transferred.rotateKeys();
        assert.deepEqual(
            transferred.members.map((m) => m.id),
            ids
        );
        assert.deepEqual(
            transferred.accessors.map((a) => a.id),
            [member.id]
        );
        const rotated = new Org().fromJSON(transferred.toJSON());
        await rotated.unlock(member as UnlockedAccount);
        await rotated.verifyAll();
    });

    test("rotating Space keys only sends confirmation invites to other accounts", async () => {
        const { app, member } = await sharedVaultFixture({ readOnly: false });
        const space = app.getOrg("org")!;
        const rotated = await app.rotateOrgKeys(space);
        assert.deepEqual(
            rotated.members.map((m) => m.id),
            space.members.map((m) => m.id)
        );
        assert.equal(rotated.getMember(app.account!)!.status, OrgMemberStatus.Active);
        assert.equal(rotated.getMember(member)!.status, OrgMemberStatus.Suspended);
        assert.deepEqual(
            rotated.invites.map((invite) => invite.email),
            [member.email]
        );
    });

    test("creating and renaming a local group keeps the server-assigned ID", async () => {
        const { app } = await fixture();
        const space = app.getOrg("org")!;
        const group = await app.createGroup(space, "Team", [], []);
        assert.ok(group.id);
        await app.updateGroup(space, group, { name: "Design" });
        assert.equal(app.getOrg(space.id)!.getGroup("Design")!.id, group.id);
    });

    test("a member restore is visible to the Space owner after sync", async () => {
        const { app, vault, member, device } = await sharedVaultFixture({ readOnly: false });
        const itemId = "item-shared";
        await app.updateItem(app.getItem(itemId)!.item, { name: "Edited" });

        const client = await device("writer-device");
        const item = client.getItem(itemId)!.item;
        const source = item.history[0];
        await client.updateItem(item, { name: source.name, restoredFrom: source.updated });

        await app.syncVault({ id: vault.id });
        const restored = app.getItem(itemId)!.item;
        assert.equal(restored.name, source.name);
        assert.equal(restored.updatedBy, member.id);
        assert.equal(restored.restoredFrom?.getTime(), source.updated.getTime());
    });

    test("read-only members sync their own passkey usage without modifying the shared vault", async () => {
        const { app, vault, device, asMember: asReader, api } = await sharedVaultFixture({ readOnly: true });
        const key = new Passkey({ credentialId: "team-key", rpId: "example.test" });
        vault.items.addPasskey("item-shared", key);
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const encrypted = await api.getVault(vault.id);
        assert.ok(encrypted.requiresPasskeySupport);
        const first = await device("reader-one"),
            second = await device("reader-two");
        const shared = first.getVault(vault.id)!;
        assert.equal(first.isEditable(shared), false);
        const item = shared.items.get("item-shared")!;
        assert.deepEqual(item.passkeys, [key]);
        await assert.rejects(first.addItems([item], shared), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
        const ordinary = new VaultItem({ id: "ordinary" });
        await assert.rejects(first.addItems([ordinary], shared), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
        assert.equal(shared.items.get(ordinary.id), null);
        await assert.rejects((await asReader()).updateVault(encrypted), { code: ErrorCode.INSUFFICIENT_PERMISSIONS });
        const used = new Date();
        await first.updateLastUsed(item, key.credentialId, used);
        await first.syncAccount();
        await second.syncAccount();
        assert.deepEqual(second.account!.passkeyLastUsed.get(key.credentialId), used);
        assert.deepEqual(second.account!.itemLastUsed.get(item.id), used);
        await app.syncAccount();
        assert.equal(app.account!.passkeyLastUsed.size, 0);
        assert.equal(app.account!.itemLastUsed.size, 0);
        assert.equal((await api.getVault(vault.id)).revision, encrypted.revision);
        assert.equal(shared.items.hasChanges, false);
        assert.equal(item.history.length, 0);
    });

    for (const id of ["private", "shared"]) {
        test(`the first save of a new ${id} item skips the template and later edits preserve history`, async () => {
            const { app, remoteItem } = await fixture();
            const item = () => app.getItem(`item-${id}`)!.item;
            await app.updateItem(item(), {
                initialSave: true,
                name: "First save",
                fields: [new Field({ type: FieldType.Username, value: "alice" })],
                tags: ["work"],
            });
            assert.equal((await remoteItem(id)).history.length, 0);

            await app.updateItem(item(), { name: "Second save" });
            const saved = await remoteItem(id);
            assert.equal(saved.history.length, 1);
            assert.equal(saved.history[0].name, "First save");
            assert.equal(saved.history[0].fields[0].value, "alice");
            assert.deepEqual(saved.history[0].tags, ["work"]);
            assert.equal(saved.history[0].updatedBy, app.account!.id);
        });

        test(`a restored ${id} version retains its source timestamp across sync and subsequent edits`, async () => {
            const { app, remoteItem } = await fixture();
            const item = () => app.getItem(`item-${id}`)!.item;
            await app.updateItem(item(), { name: "Edited" });
            const source = (await remoteItem(id)).history[0];
            assert.equal(source.restoredFrom, undefined);

            await app.updateItem(item(), { name: source.name, restoredFrom: source.updated });
            const restored = await remoteItem(id);
            assert.equal(restored.name, source.name);
            assert.equal(restored.restoredFrom?.getTime(), source.updated.getTime());
            assert.equal(restored.history[0].restoredFrom, undefined);

            await app.updateItem(item(), { name: "Edited again" });
            const edited = await remoteItem(id);
            assert.equal(edited.restoredFrom, undefined);
            assert.equal(edited.history[0].restoredFrom?.getTime(), source.updated.getTime());
            assert.equal(edited.history[0].updated.getTime(), restored.updated.getTime());
            assert.equal(edited.history[0].updatedBy, app.account!.id);
        });

        test(`auditing a stale ${id} password preserves the synced rotation and history`, async () => {
            const { app, secondClient, remoteItem } = await fixture();
            const itemId = `item-${id}`;
            const fields = (value: string) => [new Field({ type: FieldType.Password, value })];
            await app.updateItem(app.getItem(itemId)!.item, { fields: fields("original") });
            const second = await secondClient();
            const stale = second.getItem(itemId)!.item;
            const timestamp = stale.updated.getTime();
            await app.updateItem(app.getItem(itemId)!.item, { fields: fields("rotated") });
            const expected = app.getItem(itemId)!.item.toJSON();
            const items = second.getVault(id)!.items;
            const results = [{ type: AuditType.WeakPassword, fieldIndex: 0 }];
            assert.ok(items.setAuditResults(stale, results));
            assert.deepEqual(stale.auditResults, results);
            assert.ok(stale.lastAudited);
            assert.equal(stale.updated.getTime(), timestamp);
            assert.equal(items.hasChanges, false);

            await second.syncVault({ id });
            await app.syncVault({ id });
            for (const item of [second.getItem(itemId)!.item, app.getItem(itemId)!.item, await remoteItem(id)]) {
                assert.equal(item.fields[0].value, "rotated");
                assert.equal(item.history[0].fields[0].value, "original");
                assert.equal(item.toJSON(), expected);
            }
            assert.equal(second.getVault(id)!.items.setAuditResults(stale, results), false);
        });

        test(`stale ${id} upload merges edits from two clients and retries`, async () => {
            const { app, api, edit, secondClient, remote } = await fixture();
            const second = await secondClient();
            const staleRevision = second.getVault(id)!.revision;
            const added = new VaultItem({ id: `second-${id}`, name: "Second client's item" });
            second.getVault(id)!.items.update(added);
            await second.saveVault(second.getVault(id)!);

            await edit(id, "First client's edit");
            await app.syncVault({ id });

            let conflicts = 0;
            const update = api.updateVault;
            (second.api as any).updateVault = async (vault: Vault) => {
                try {
                    return await update(vault);
                } catch (error) {
                    if (error.code === ErrorCode.OUTDATED_REVISION) conflicts++;
                    throw error;
                }
            };
            await second.syncVault({ id, revision: staleRevision });

            assert.equal(conflicts, 1);
            assert.equal(second.getItem(`item-${id}`)!.item.name, "First client's edit");
            assert.equal(second.getItem(added.id)!.item.name, added.name);
            const uploaded = await remote.get(Vault, id);
            await uploaded.unlock(app.account as UnlockedAccount);
            assert.equal(uploaded.items.get(`item-${id}`)!.name, "First client's edit");
            assert.equal(uploaded.items.get(added.id)!.name, added.name);
            await app.syncVault({ id });
            assert.equal(app.getItem(added.id)!.item.name, added.name);
        });

        test(`offline ${id} edits survive a concurrent remote update`, async () => {
            const { app, api, edit, secondClient, remote } = await fixture();
            const second = await secondClient();
            const added = new VaultItem({ id: `offline-${id}`, name: "Offline item" });
            second.getVault(id)!.items.update(added);
            await second.saveVault(second.getVault(id)!);

            (second.api as any).getVault = async () => {
                throw new Err(ErrorCode.FAILED_CONNECTION);
            };
            await second.syncVault({ id });
            assert.equal(second.getVault(id)!.items.hasChanges, true);

            await edit(id, "Online edit");
            await app.syncVault({ id });
            const online = await remote.get(Vault, id);
            await online.unlock(app.account as UnlockedAccount);
            assert.equal(online.items.get(`item-${id}`)!.name, "Online edit");
            (second.api as any).getVault = api.getVault;
            await second.syncVault({ id });

            const uploaded = await remote.get(Vault, id);
            await uploaded.unlock(app.account as UnlockedAccount);
            assert.equal(uploaded.items.get(`item-${id}`)!.name, "Online edit");
            assert.equal(uploaded.items.get(added.id)!.name, added.name);
            assert.equal(second.getItem(`item-${id}`)!.item.name, "Online edit");
            assert.equal(second.getVault(id)!.items.hasChanges, false);
            await app.syncVault({ id });
            assert.equal(app.getItem(added.id)!.item.name, added.name);
        });

        test(`remote ${id} deletion merges with an offline addition`, async () => {
            const { app, secondClient, remote } = await fixture();
            const second = await secondClient();
            const added = new VaultItem({ id: `offline-${id}`, name: "Offline item" });
            second.getVault(id)!.items.update(added);
            await second.saveVault(second.getVault(id)!);

            const removed = app.getItem(`item-${id}`)!.item;
            app.getVault(id)!.items.remove(removed);
            await app.saveVault(app.getVault(id)!);
            await app.syncVault({ id });
            await second.syncVault({ id });

            const uploaded = await remote.get(Vault, id);
            await uploaded.unlock(app.account as UnlockedAccount);
            assert.equal(uploaded.items.get(removed.id), null);
            assert.equal(uploaded.items.get(added.id)!.name, added.name);
            assert.equal(second.getItem(removed.id), null);
            await app.syncVault({ id });
            assert.equal(app.getItem(added.id)!.item.name, added.name);
        });

        test(`failed ${id} upload keeps pending edits for retry`, async () => {
            const { app, api, edit, remoteItem } = await fixture();
            await edit(id, "Pending edit");
            const update = api.updateVault;
            (app.api as any).updateVault = async () => {
                throw new Err(ErrorCode.FAILED_CONNECTION);
            };

            await app.syncVault({ id });
            assert.equal(app.getVault(id)!.items.hasChanges, true);
            assert.equal((await remoteItem(id)).name, "Initial item");

            let uploads = 0;
            (app.api as any).updateVault = async (vault: Vault) => {
                uploads++;
                return update(vault);
            };
            await app.syncVault({ id });
            assert.equal(uploads, 1);
            assert.equal(app.getItem(`item-${id}`)!.item.name, "Pending edit");
            assert.equal((await remoteItem(id)).name, "Pending edit");
            assert.equal(app.getVault(id)!.items.hasChanges, false);
        });

        test(`uploaded ${id} vault has no pending local changes`, async () => {
            const { app, api, edit } = await fixture();
            await edit(id, "Uploaded edit");

            await app.syncVault({ id });
            const uploaded = await api.getVault(id);
            await uploaded.unlock(app.account as UnlockedAccount);

            assert.equal(uploaded.items.hasChanges, false);
            assert.equal(app.getVault(id)!.items.hasChanges, false);
        });

        test(`lock waits for ${id} sync and preserves offline changes`, async () => {
            const { app, platform, edit, restart, remoteItem } = await fixture();
            await edit(id, "Offline edit");
            const original = platform.crypto.decrypt;
            const pause = gate();
            platform.crypto.decrypt = async function (...args: any[]) {
                if (!(args[2] instanceof RSAEncryptionParams)) return original.apply(platform.crypto, args as any);
                platform.crypto.decrypt = original;
                const result = await original.apply(platform.crypto, args as any);
                await pause.wait();
                return result;
            } as typeof original;
            const syncing = app.syncVault({ id });
            await pause.reached;
            const locking = app.lock();
            assert.equal(app.state.locked, false);
            pause.release();
            await syncing;
            await locking;
            assert.equal(app.state.locked, true);
            assert.equal(app.getItem(`item-${id}`), null);
            const fresh = await restart();
            assert.equal(fresh.getItem(`item-${id}`)!.item.name, "Offline edit");
            assert.equal((await remoteItem(id)).name, "Offline edit");
        });

        test(`lock waits for ${id} upload acknowledgment and keeps later changes`, async () => {
            const { app, platform, api, edit, restart, remoteItem } = await fixture();
            await edit(id, "First edit");
            const ready = gate();
            const pause = gate();
            const update = api.updateVault;
            (app.api as any).updateVault = async (vault: Vault) => {
                const acknowledgment = await update(vault);
                const original = platform.crypto.decrypt;
                platform.crypto.decrypt = async function (...args: any[]) {
                    if (!(args[2] instanceof RSAEncryptionParams)) return original.apply(platform.crypto, args as any);
                    platform.crypto.decrypt = original;
                    const result = await original.apply(platform.crypto, args as any);
                    await pause.wait();
                    return result;
                } as typeof original;
                ready.release();
                return acknowledgment;
            };
            const syncing = app.syncVault({ id });
            await ready.hold;
            await pause.reached;
            await edit(id, "Second edit");
            const locking = app.lock();
            pause.release();
            await syncing;
            await locking;
            const fresh = await restart();
            assert.equal(fresh.getItem(`item-${id}`)!.item.name, "Second edit");
            assert.equal(fresh.getVault(id)!.items.hasChanges, true);
            await fresh.syncVault({ id });
            assert.equal((await remoteItem(id)).name, "Second edit");
        });

        test(`overlapping ${id} saves leave decryptable latest data`, async () => {
            const { platform, edit, restart } = await fixture();
            const original = platform.crypto.encrypt;
            const pause = gate();
            platform.crypto.encrypt = async function (...args: any[]) {
                if (!(args[2] instanceof AESEncryptionParams)) return original.apply(platform.crypto, args as any);
                platform.crypto.encrypt = original;
                const result = await original.apply(platform.crypto, args as any);
                await pause.wait();
                return result;
            } as typeof original;
            const first = edit(id, "First edit");
            await pause.reached;
            const second = edit(id, "Second edit");
            pause.release();
            await Promise.all([first, second]);
            const fresh = await restart();
            assert.equal(fresh.getItem(`item-${id}`)!.item.name, "Second edit");
            assert.equal(fresh.getVault(id)!.items.hasChanges, true);
        });
    }

    test("a delayed local save cannot replace a newer vault edit", async () => {
        const { local, edit, restart } = await fixture();
        const save = local.save.bind(local);
        const pause = gate();
        let first = true;
        local.save = async (object) => {
            if (!(object instanceof AppState)) {
                return save(object);
            }
            const snapshot = new AppState().fromJSON(object.toJSON());
            if (first) {
                first = false;
                await pause.wait();
            }
            return save(snapshot);
        };

        const earlier = edit("private", "First edit");
        await pause.reached;
        const later = edit("private", "Second edit");
        pause.release();
        await Promise.all([earlier, later]);

        const fresh = await restart();
        assert.equal(fresh.getItem("item-private")!.item.name, "Second edit");
    });

    test("lock includes a vault save started while an earlier sync is pending", async () => {
        const { app, local, api, edit, restart } = await fixture();
        const network = gate();
        (app.api as any).getVault = async (id: string) => {
            if (id === "private") {
                await network.wait();
                throw new Error("offline");
            }
            return api.getVault(id);
        };
        const syncing = app.syncVault({ id: "private" });
        await network.reached;
        const locking = app.lock();

        const save = local.save.bind(local);
        const persistence = gate();
        let paused = false;
        local.save = async (object) => {
            if (object instanceof AppState && !paused) {
                paused = true;
                const snapshot = new AppState().fromJSON(object.toJSON());
                await persistence.wait();
                return save(snapshot);
            }
            return save(object);
        };
        const editing = edit("shared", "Saved during lock");
        await persistence.reached;
        network.release();
        await syncing;
        let locked = false;
        locking.then(() => (locked = true));
        await Promise.resolve();
        assert.equal(locked, false);

        persistence.release();
        await editing;
        await locking;
        const fresh = await restart();
        assert.equal(fresh.getItem("item-shared")!.item.name, "Saved during lock");
    });
});
