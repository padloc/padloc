import { DirectorySettings, DirectorySyncError, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { Org, OrgID, OrgMemberStatus } from "@padloc/core/src/org";
import { getOptional, Storable, Storage } from "@padloc/core/src/storage";

// A saved connection remains manageable in Enterprise without its provider.
export class DirectoryConnection extends Storable {
    get kind() {
        return "directoryconfig";
    }
    get connectionId() {
        return this.provider + ":" + this.id;
    }
    constructor(public id: OrgID = "") {
        super();
    }

    provider = "";
    syncMembers = true;
    syncGroups = true;
}

// Keep activity separate from credentials so a concurrent write can never
// undo token rotation or re-enable a disabled integration.
export class DirectoryActivity extends Storable {
    lastUpdate = "";
    lastAttempt = "";
    lastOperation = "";
    lastOutcome: "" | "changed" | "unchanged" | "error" = "";
    lastPoll = "";
    recentErrors: DirectorySyncError[] = [];

    constructor(public id: OrgID = "") {
        super();
    }
}

// Revocation keeps the provider roster for a subsequent reconnection.
export class DirectoryData extends Storable {
    get kind() {
        return "directorydata";
    }

    constructor(public id: OrgID = "") {
        super();
    }
}

// Local access checks use stable Space IDs. Only the provider resolves remote identities.
export class DirectoryLinks extends Storable {
    users: {
        id: string;
        email: string;
        memberId: string;
        accountId?: string;
        sourceEmail?: string;
        inactive?: boolean;
        resume?: OrgMemberStatus;
    }[] = [];
    groups: { id: string; name: string; groupId: string }[] = [];
    ignoredUserIds: string[] = [];
    ignoredGroupIds: string[] = [];

    constructor(public id: OrgID = "") {
        super();
    }
}

// Directory-only changes do not rewrite every account and vault. An ordinary
// Space edit refreshes the account summaries and supersedes the marker.
export class DirectoryRevision extends Storable {
    baseRevision = "";
    revision = "";
    constructor(public id: OrgID = "") {
        super();
    }
}

export interface ManagedDirectoryEntries {
    memberIds: Set<string>;
    inactiveMemberIds: Set<string>;
    groupIds: Set<string>;
}

export class DirectoryStore {
    // Configured providers supply the write operations. Without a provider
    // an owner can still inspect activity and revoke the connection.
    update?(params: UpdateDirectorySettingsParams): Promise<DirectorySettings>;
    rotate?(orgId: OrgID): Promise<DirectorySettings>;
    reconcile?(org: Org): Promise<boolean>;

    constructor(protected storage: Storage) {}

    async revision({ id, revision }: { id: OrgID; revision: string }) {
        const marker = await getOptional(this.storage, DirectoryRevision, id);
        return marker?.baseRevision === revision ? marker.revision : revision;
    }

    async managed(id: OrgID) {
        const config = await getOptional(this.storage, DirectoryConnection, id);
        if (!config) return;
        const links = await getOptional(this.storage, DirectoryLinks, id);
        if (!links) return;
        const members = config.syncMembers ? links.users : [];
        const groups = config.syncGroups ? links.groups : [];
        return {
            memberIds: new Set(members.map((link) => link.memberId)),
            inactiveMemberIds: new Set(members.filter((link) => link.inactive).map((link) => link.memberId)),
            groupIds: new Set(groups.map((link) => link.groupId)),
        };
    }

    // A local status or identity change, including account recovery, must
    // prevent the provider from restoring access when it returns.
    async invalidateSuspensions(org: Org, recoveredAccountId?: string) {
        const links = await getOptional(this.storage, DirectoryLinks, org.id);
        if (!links?.users.some((link) => link.resume)) return;
        const members = new Map(org.members.map((member) => [member.id, member]));
        let changed = false;
        for (const link of links.users) {
            if (!link.resume) continue;
            const member = members.get(link.memberId);
            if (
                member?.status !== OrgMemberStatus.Suspended ||
                member.email !== link.email ||
                member.accountId !== link.accountId ||
                (recoveredAccountId && member.accountId === recoveredAccountId)
            ) {
                delete link.resume;
                changed = true;
            }
        }
        if (changed) await this.storage.save(links);
    }

    protected async settings(config: DirectoryConnection) {
        const activity = await getOptional(this.storage, DirectoryActivity, config.id);
        return Object.assign(new DirectorySettings(), {
            provider: config.provider,
            connectionId: config.connectionId,
            lastAttempt: activity?.lastAttempt || "",
            lastOperation: activity?.lastOperation || "",
            lastOutcome: activity?.lastOutcome || "",
            lastPoll: activity?.lastPoll || "",
            enabled: true,
            syncMembers: config.syncMembers,
            syncGroups: config.syncGroups,
            lastUpdate: activity?.lastUpdate || "",
            recentErrors: activity?.recentErrors || [],
        });
    }

    async get(id: OrgID) {
        const config = await getOptional(this.storage, DirectoryConnection, id);
        return config ? this.settings(config) : new DirectorySettings();
    }

    async disable(id: OrgID) {
        if (!(await getOptional(this.storage, DirectoryConnection, id))) return false;
        // Once disconnected the server cannot track changes to suspensions.
        // Leave those decisions with the Space owner, including after reactivation.
        const links = await getOptional(this.storage, DirectoryLinks, id);
        if (links?.users.some((link) => link.resume)) {
            for (const link of links.users) delete link.resume;
            await this.storage.save(links);
        }
        await this.storage.delete(new DirectoryConnection(id));
        await this.storage.delete(new DirectoryRevision(id));
        return true;
    }
}
