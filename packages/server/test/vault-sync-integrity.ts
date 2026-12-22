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
import { Org } from "@padloc/core/src/org";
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
    const controller = async () =>
        new Controller(server, {
            id: "request",
            account: await remote.get(Account, account.id),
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
        getAuthInfo: async () => (await controller()).getAuthInfo(),
        getOrg: async (id: string) => (await controller()).getOrg(id),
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
    return { app, local, remote, platform, api, edit, restart, remoteItem, secondClient, updateVault };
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
        const used = new Date();
        assert.ok(other.mainVault!.items.recordPasskeyUse(login.id, next.credentialId, used));
        await other.saveVault(other.mainVault!);
        await other.syncVault({ id: vault.id });
        await app.syncVault({ id: vault.id });
        const item = app.getItem(login.id)!.item;
        assert.equal(item.passkeys[1].lastUsed, undefined);
        assert.deepEqual(item.passkeys[0].lastUsed, used);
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

    test("merges reordered passkeys with concurrent usage, additions and deletion", () => {
        const [a, b, c, d] = ["a", "b", "c", "d"].map((credentialId) => new Passkey({ credentialId }));
        const login = (...passkeys: Passkey[]) => new VaultItem({ id: "login", passkeys });
        const local = new VaultItemCollection([login(a, b, c)]);
        const remote = local.clone();
        local.update(login(c, b, a));
        const used = new Date();
        remote.update(login(d, new Passkey({ ...a, lastUsed: used }), c));
        remote.clearChanges();
        local.merge(remote);
        const keys = local.get("login")!.passkeys;
        assert.deepEqual(
            keys.map((key) => key.credentialId),
            ["d", "c", "a"]
        );
        assert.deepEqual(keys[2].lastUsed, used);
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

    test("pending usage cannot restore a deleted passkey or overwrite a later use", () => {
        const passkey = new Passkey({ credentialId: "credential" });
        const item = new VaultItem({ id: "passkey", passkeys: [passkey] });
        const pending = new VaultItemCollection([item]);
        pending.recordPasskeyUse(item.id, passkey.credentialId, new Date(1000));
        const restored = pending.clone();
        restored.merge(new VaultItemCollection());
        assert.equal(restored.get(item.id), null);
        assert.equal(restored.hasChanges, false);

        const newer = pending.clone();
        newer.recordPasskeyUse(item.id, passkey.credentialId, new Date(2000));
        newer.clearChanges();
        pending.merge(newer);
        assert.deepEqual(pending.get(item.id)?.passkeys[0]?.lastUsed, new Date(2000));
        assert.equal(pending.hasChanges, false);
    });

    test("syncs passkey usage without editing history, expiration or concurrent changes", async () => {
        const { app, secondClient } = await fixture();
        const vault = app.mainVault!;
        const passkey = new Passkey({ credentialId: "credential", rpId: "example.test" });
        const item = new VaultItem({ id: "passkey", name: "Original", passkeys: [passkey], expiresAfter: 30 });
        vault.items.update(item);
        await app.saveVault(vault);
        await app.syncVault({ id: vault.id });
        const second = await secondClient();
        const items = second.mainVault!.items;
        assert.equal(items.get(item.id)!.passkeys[0].lastUsed, undefined);
        const used = new Date();
        assert.equal(items.recordPasskeyUse(item.id, "different", used), false);
        assert.ok(items.recordPasskeyUse(item.id, passkey.credentialId, used));
        await second.saveVault(second.mainVault!);
        await app.updateItem(app.getItem(item.id)!.item, { name: "Renamed" });
        const renamed = app.getItem(item.id)!.item.clone();
        assert.equal(renamed.history.length, 1);
        await second.syncVault({ id: vault.id });
        await app.syncVault({ id: vault.id });
        for (const client of [app, second]) {
            const synced = client.getItem(item.id)!.item;
            assert.equal(synced.name, renamed.name);
            assert.deepEqual(synced.history, renamed.history);
            assert.deepEqual(synced.updated, renamed.updated);
            assert.deepEqual(synced.expiresAt, renamed.expiresAt);
            assert.deepEqual(synced.passkeys[0].created, passkey.created);
            assert.deepEqual(synced.passkeys[0].lastUsed, used);
            assert.deepEqual(client.state.lastUsed.get(item.id), used);
            assert.deepEqual(client.state.toRaw().lastUsed, [[item.id, used.toISOString()]]);
        }
    });

    for (const id of ["private", "shared"]) {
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
