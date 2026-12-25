import { assert } from "chai";
import { suite, test } from "mocha";
// Initialize the shared platform before App to avoid its storage import cycle.
import "../src/platform";
import { App } from "../src/app";
import { AuthInfo } from "../src/api";
import { Account } from "../src/account";
import { Invite } from "../src/invite";
import { Org, OrgMember, OrgRole } from "../src/org";
import { OrgProvisioning, Provisioning, ProvisioningStatus } from "../src/provisioning";

function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

class SyncApp extends App {
    constructor() {
        super({
            send: async () => {
                throw new Error("Unexpected network request");
            },
        });
    }
    fetchAuthInfo = async () => {};
    fetchAccount = async () => {};
    fetchOrgs = async () => {};
    autoHandleInvites = async () => {};
    syncVaults = async () => {};
    save = async () => {};
    setStats = async () => {};
    publish = () => {};
}

suite("Synchronization state", () => {
    test("only owners can act on accepted, unexpired invitations in active Spaces", () => {
        const app = new SyncApp();
        const account = new Account();
        account.email = "owner@example.test";
        app.state.account = account;
        const org = new Org();
        const owner = new OrgMember({ email: account.email, role: OrgRole.Owner });
        org.members = [owner];
        const provisioning = new OrgProvisioning({ orgId: org.id });
        app.state.authInfo = new AuthInfo({ provisioning: new Provisioning({ orgs: [provisioning] }) });
        const expires = new Date(Date.now() + 60000);
        const accepted = Object.assign(new Invite("ready@example.test"), { expires, invitee: {} });
        org.invites = [
            accepted,
            Object.assign(new Invite("waiting@example.test"), { expires }),
            Object.assign(new Invite("expired@example.test"), { expires: new Date(0), invitee: {} }),
        ];

        assert.deepEqual(app.getInvitesToConfirm(org), [accepted]);
        owner.role = OrgRole.Admin;
        assert.isEmpty(app.getInvitesToConfirm(org));
        owner.role = OrgRole.Owner;
        provisioning.status = ProvisioningStatus.Frozen;
        assert.isEmpty(app.getInvitesToConfirm(org));
        provisioning.status = ProvisioningStatus.Active;
        org.invites = [];
        assert.isEmpty(app.getInvitesToConfirm(org));
    });

    test("only unexpired invites awaiting a response appear in navigation", () => {
        const app = new SyncApp();
        const summary = { orgId: "org", orgName: "Example", expires: new Date(Date.now() + 60000).toISOString() };
        const pending = { ...summary, id: "pending", accepted: false };
        app.state.authInfo = new AuthInfo({
            invites: [
                { ...summary, id: "accepted", accepted: true },
                { ...summary, id: "expired", accepted: false, expires: new Date(0).toISOString() },
                { ...summary, id: "unknown" },
                pending,
            ],
        });

        assert.deepEqual(app.pendingInvites, [pending]);
        pending.accepted = true;
        assert.isEmpty(app.pendingInvites);
        assert.lengthOf(app.authInfo!.invites, 4);
    });

    test("lock waits for a failed synchronization to settle", async () => {
        const app = new SyncApp();
        const pending = deferred();
        app.fetchAuthInfo = () => pending.promise;
        const syncing = app.synchronize().catch((error) => error);
        const locking = app.lock();
        let locked = false;
        locking.then(() => (locked = true));
        await Promise.resolve();
        assert.isFalse(locked);
        pending.reject(new Error("offline"));
        await syncing;
        await locking;
        assert.isTrue(locked);
        assert.isFalse(app.state.syncing);
    });

    test("lock waits for queued vault synchronization", async () => {
        const app = new SyncApp();
        const first = deferred();
        const second = deferred();
        const active = (app as any)._queueSync({ id: "synthetic" }, () => first.promise);
        const queued = (app as any)._queueSync({ id: "synthetic" }, () => second.promise);
        const locking = app.lock();
        let locked = false;
        locking.then(() => (locked = true));

        first.resolve();
        await active;
        assert.isFalse(locked);
        assert.isTrue(app.state.syncing);
        second.resolve();
        await queued;
        await locking;
        assert.isTrue(locked);
        assert.isFalse(app.state.syncing);
    });

    test("offline failure clears syncing and preserves the error", async () => {
        const app = new SyncApp();
        const failure = new Error("offline");
        app.fetchAuthInfo = async () => {
            throw failure;
        };
        const error = await app.synchronize().then(
            () => null,
            (error) => error
        );
        assert.strictEqual(error, failure);
        assert.isFalse(app.state.syncing, "expired auto-lock can proceed after failed sync");
    });

    test("a failed sync cannot clear a concurrent synchronization", async () => {
        const app = new SyncApp();
        const first = deferred(),
            second = deferred();
        let calls = 0;
        app.fetchAuthInfo = () => (++calls === 1 ? first.promise : second.promise);
        const failed = app.synchronize().catch((error) => error);
        const running = app.synchronize();
        first.reject(new Error("offline"));
        await failed;
        assert.isTrue(app.state.syncing);
        second.resolve();
        await running;
        assert.isFalse(app.state.syncing);
    });

    test("active and queued vault work keeps syncing true until it settles", async () => {
        const app = new SyncApp();
        const first = deferred(),
            second = deferred();
        const active = (app as any)._queueSync({ id: "synthetic" }, () => first.promise);
        const queued = (app as any)._queueSync({ id: "synthetic" }, () => second.promise);
        app.fetchAuthInfo = async () => {
            throw new Error("offline");
        };
        await app.synchronize().catch(() => {});
        assert.isTrue(app.state.syncing);
        first.resolve();
        await active;
        assert.isTrue(app.state.syncing, "queued work still holds the lock barrier");
        second.resolve();
        await queued;
        assert.isFalse(app.state.syncing);
    });
});
