import { Group, Org, OrgMember, OrgMemberStatus, OrgRole } from "../src/org";
import { Account } from "../src/account";
import { assertResolve } from "../src/spec/spec";
import { assert } from "chai";
import { suite, test } from "mocha";

suite("Org", () => {
    const password = "correct horse battery staple";
    const account = new Account();
    let org = new Org();
    org.name = "My Organization";

    test("serialization preserves membership, account and group IDs independently", () => {
        const space = new Org();
        const member = new OrgMember({
            id: "membership",
            accountId: "account",
            email: "member@example.test",
            status: OrgMemberStatus.Suspended,
        });
        space.members = [member];
        space.groups = [
            new Group({ id: "group", name: "Team", members: [{ email: member.email, accountId: member.accountId }] }),
        ];
        const raw = space.toRaw();
        assert.equal(raw.version, "4.0.0");
        assert.equal(raw.members[0].version, raw.version);
        assert.equal(raw.groups[0].version, raw.version);
        const restored = new Org().fromRaw(raw);
        assert.equal(restored.members[0].id, member.id);
        assert.equal(restored.members[0].accountId, member.accountId);
        assert.equal(restored.members[0].status, OrgMemberStatus.Suspended);
        assert.equal(restored.groups[0].id, "group");
        assert.deepEqual(restored.groups[0].members, space.groups[0].members);
        assert.strictEqual(restored.getMembersForGroup(restored.groups[0])[0], restored.members[0]);
    });

    test("Resolve a history editor by account ID without matching missing or unknown IDs", () => {
        const space = new Org();
        const editor = new OrgMember({ accountId: "editor", email: "editor@example.test" });
        space.members = [new OrgMember({ email: "pending@example.test" }), editor];

        assert.strictEqual(space.getMember({ accountId: "editor" }), editor);
        assert.isUndefined(space.getMember({ accountId: "former-member" }));
        assert.isUndefined(space.getMember({ accountId: "" }));
        assert.isUndefined(space.getMember({ email: "other@example.test", accountId: "editor" }));
    });

    test("Space settings require the active owner's account", () => {
        const space = new Org();
        const owner = { id: "owner", email: "owner@example.test" };
        const member = new OrgMember({
            accountId: owner.id,
            email: owner.email,
            role: OrgRole.Owner,
            status: OrgMemberStatus.Active,
        });
        space.members = [member];
        assert.isTrue(space.isActiveOwner(owner));
        assert.isFalse(space.isActiveOwner({ ...owner, id: "another" }));
        assert.isFalse(space.isActiveOwner({ ...owner, email: "another@example.test" }));
        member.status = OrgMemberStatus.Suspended;
        assert.isFalse(space.isActiveOwner(owner));
        member.status = OrgMemberStatus.Provisioned;
        assert.isFalse(space.isActiveOwner(owner));
        member.status = OrgMemberStatus.Active;
        member.role = OrgRole.Admin;
        assert.isFalse(space.isActiveOwner(owner));
        member.role = OrgRole.Member;
        assert.isFalse(space.isActiveOwner(owner));
    });

    test("Create Org", async () => {
        await account.initialize(password);
        await org.initialize(account);

        assert.instanceOf(org.privateKey, Uint8Array);
        assert.instanceOf(org.publicKey, Uint8Array);
        assert.isTrue(org.isOwner(account));
        assert.isTrue(org.isAdmin(account));
        assert.ok(org.getMember(account));
        assertResolve(assert, async () => await account.verifyOrg(org), "Org should verify");
        assertResolve(assert, async () => await org.verify(org.getMember(account)!), "Member should verify");
    });

    test("Load/Unlock Org", async () => {
        org = new Org().fromRaw(org.toRaw());

        assert.ok(!org.privateKey, "Private key should in accessible before explicitly accessed by an admin");

        // Members and groups should be verifiable even without admin access
        assert.instanceOf(org.publicKey, Uint8Array);
        assert.isTrue(org.isAdmin(account));
        assert.ok(org.getMember(account));
        assertResolve(assert, async () => await org.verify(org.getMember(account)!), "Member should verify");

        await org.unlock(account);

        assert.instanceOf(
            org.privateKey,
            Uint8Array,
            "Private key should be available after accessing via admin account"
        );
    });
});
