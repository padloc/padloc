import { Account, AccountID } from "@padloc/core/src/account";
import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { Err, ErrorCode, serverMessage } from "@padloc/core/src/error";
import { Invite } from "@padloc/core/src/invite";
import { Group, Org, OrgID, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import { Context, Controller, Server } from "@padloc/core/src/server";
import { inTransaction } from "@padloc/core/src/storage";
import { emailKey } from "@padloc/core/src/util";
import { DirectoryStore, ManagedDirectoryEntries } from "./directory-store";

export class EnterpriseController extends Controller {
    constructor(server: Server, context: Context, readonly directory: DirectoryStore) {
        super(server, context);
    }

    // Each Space edit loads a fresh Org inside its transaction. The membership
    // rules stay the same from validation through the response for that edit.
    private readonly _edits = new WeakMap<Org, ManagedDirectoryEntries | undefined>();

    private _managed(org: Org) {
        return this._edits.has(org) ? this._edits.get(org) : this.directory.managed(org.id);
    }

    async getAuthInfo() {
        const info = await super.getAuthInfo();
        if (this.directory.update) info.serverCapabilities.push("directorySync");
        return info;
    }

    // Directory events update one revision marker instead of rewriting every
    // account. Never persist these projected revisions on the request account.
    private async _accountResponse(account: Account) {
        if (!account.orgs.length) return account;
        const revisions = await Promise.all(account.orgs.map((info) => this.directory.revision(info)));
        if (revisions.every((revision, i) => revision === account.orgs[i].revision)) return account;
        const result = new Account().fromRaw(account.toRaw());
        result.orgs = account.orgs.map((info, i) => ({ ...info, revision: revisions[i] }));
        return result;
    }

    async getAccount(id?: AccountID) {
        return this._accountResponse(await super.getAccount(id));
    }

    async updateAccount(input: Account) {
        const account = await super.updateAccount(input);
        return this._accountResponse(account);
    }

    protected async _suspendMembership(org: Org, account: Account) {
        await super._suspendMembership(org, account);
        await this.directory.invalidateSuspensions(org, account.id);
    }

    async updateMetaData(org: Org) {
        const managed = await this._managed(org);
        await super.updateMetaData(org, managed?.memberIds);
        await this.directory.invalidateSuspensions(org);
    }

    protected async _orgResponse(org: Org) {
        const managed = await this._managed(org);
        this._edits.delete(org);
        for (const member of org.members) {
            member.directoryManaged = managed?.memberIds.has(member.id) || undefined;
            member.directorySuspended = managed?.inactiveMemberIds.has(member.id) || undefined;
        }
        for (const group of org.groups) group.directoryManaged = managed?.groupIds.has(group.id) || undefined;
        return org;
    }

    protected async _validateInvites(org: Org, invites: Invite[]) {
        if (!invites.length) return;
        const managed = await this._managed(org);
        if (!managed?.inactiveMemberIds.size) return;
        const blocked = new Set(
            org.members
                .filter((member) => managed.inactiveMemberIds.has(member.id))
                .map((member) => emailKey(member.email))
        );
        if (invites.some((invite) => blocked.has(emailKey(invite.email))))
            throw new Err(ErrorCode.INSUFFICIENT_PERMISSIONS, serverMessage("Managed by directory sync"));
    }

    protected async _prepareOrgEntries(org: Org, members: OrgMember[], groups: Group[]) {
        await super._prepareOrgEntries(org, members, groups);
        const managed = await this.directory.managed(org.id);
        this._edits.set(org, managed);
        if (!managed) return;
        const byName = new Map(groups.map((group) => [group.name, group]));

        const denied = () => {
            throw new Err(ErrorCode.INSUFFICIENT_PERMISSIONS, serverMessage("Managed by directory sync"));
        };
        const incoming = new Map(members.map((member) => [member.email, member]));
        for (const stored of org.members) {
            if (!managed.memberIds.has(stored.id)) continue;
            const member = incoming.get(stored.email);
            if (!member) return denied();
            if (
                managed.inactiveMemberIds.has(stored.id) &&
                (member.status !== OrgMemberStatus.Suspended ||
                    member.role === OrgRole.Owner ||
                    member.accountId !== stored.accountId)
            )
                denied();
            // Confirmation may bind a provisioned member or reactivate the same
            // account. The invitee's profile name never overrides the directory.
            const confirming =
                member.accountId &&
                (!stored.accountId || member.accountId === stored.accountId) &&
                org.invites.some(
                    (invite) =>
                        invite.email === stored.email &&
                        invite.accepted &&
                        invite.invitee?.accountId === member.accountId
                );
            if (!confirming && (member.accountId !== stored.accountId || member.name !== stored.name)) denied();
            member.name = stored.name;
        }

        for (const stored of org.groups) {
            if (!managed.groupIds.has(stored.id)) continue;
            const group = byName.get(stored.name);
            if (!group || group.members.length !== stored.members.length) return denied();
            const emails = new Set(stored.members.map((m) => m.email));
            for (const { email } of group.members) {
                if (!emails.delete(email)) denied();
            }
            // Only vault grants are editable. Keep the server's member references.
            group.members = stored.members;
        }
    }

    // Reading or revoking a saved connection does not require an active sync provider.
    private async _requireDirectorySync(id: OrgID) {
        const { org, provisioning } = await this._requireActiveOwner(id);
        if (!this.directory.update) {
            throw new Err(
                ErrorCode.NOT_SUPPORTED,
                serverMessage("This Padloc instance does not support this feature!")
            );
        }
        const policy = provisioning.orgs.find((entry) => entry.orgId === id);
        if (!policy || policy.status !== ProvisioningStatus.Active || policy.features.directorySync.disabled) {
            throw new Err(ErrorCode.PROVISIONING_NOT_ALLOWED);
        }
        return org;
    }

    async getDirectorySettings(id: OrgID) {
        await this._requireActiveOwner(id);
        return this.directory.get(id);
    }

    async updateDirectorySettings(params: UpdateDirectorySettingsParams) {
        return inTransaction(this.server.storage, async () => {
            const org = await this._requireDirectorySync(params?.orgId);
            if (typeof params.syncMembers !== "boolean" || typeof params.syncGroups !== "boolean") {
                throw new Err(ErrorCode.BAD_REQUEST);
            }
            const previous = await this.directory.managed(org.id);
            const result = await this.directory.update!(params);
            await this._refreshDirectoryStatus(org, previous);
            return result;
        });
    }

    async rotateDirectoryToken(id: OrgID) {
        return inTransaction(this.server.storage, async () => {
            await this._requireDirectorySync(id);
            if (!this.directory.rotate) {
                throw new Err(ErrorCode.NOT_SUPPORTED);
            }
            return this.directory.rotate(id);
        });
    }

    async disableDirectorySync(id: OrgID) {
        return inTransaction(this.server.storage, async () => {
            const { org } = await this._requireActiveOwner(id);
            if (!(await this.directory.disable(id))) return;
            // Publish the current roster to all account summaries before Community
            // can open this database, even if the last managed entry was removed.
            await this.updateMetaData(org);
            await this.storage.save(org);
        });
    }

    private async _refreshDirectoryStatus(org: Org, previous?: ManagedDirectoryEntries) {
        const changed = await this.directory.reconcile?.(org);
        const current = await this.directory.managed(org.id);
        if (
            !changed &&
            !org.members.some((m) => !!previous?.memberIds.has(m.id) !== !!current?.memberIds.has(m.id)) &&
            !org.groups.some((g) => !!previous?.groupIds.has(g.id) !== !!current?.groupIds.has(g.id))
        )
            return;
        await this.updateMetaData(org);
        await this.storage.save(org);
    }
}
