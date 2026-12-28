import { DirectoryService, DirectorySettings, DirectorySyncError } from "@padloc/core/src/directory";
import { AsBytes } from "@padloc/core/src/encoding";
import { ErrorCode } from "@padloc/core/src/error";
import { Org, OrgID, OrgMemberStatus } from "@padloc/core/src/org";
import { Storable, StorableConstructor, Storage } from "@padloc/core/src/storage";

// Both editions must be able to migrate, revoke and delete existing integrations.
// Only the enterprise provider can issue credentials or process directory events.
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

    provider = "scim";
    syncMembers = true;
    syncGroups = true;
}

// The SCIM adapter reads credentials from the same record as the connection settings.
export class DirectoryConfig extends DirectoryConnection {
    url = "";

    @AsBytes()
    secret!: Uint8Array;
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

export class ScimDirectory<User = unknown, Group = unknown> extends Storable {
    constructor(public id: OrgID = "", public users: User[] = [], public groups: Group[] = []) {
        super();
    }
}

export async function readDirectoryRecord<T extends Storable>(
    storage: Storage,
    cls: StorableConstructor<T>,
    id: OrgID
) {
    try {
        return await storage.get(cls, id);
    } catch (error) {
        if (error.code !== ErrorCode.NOT_FOUND) {
            throw error;
        }
        return undefined;
    }
}

// These bindings are private to the server. Padloc addresses groups by name and
// members by email, while a provider keeps the same id through a rename.
export class DirectoryLinks extends Storable {
    users: {
        id: string;
        email: string;
        localId: string;
        accountId?: string;
        sourceEmail?: string;
        inactive?: boolean;
        resume?: OrgMemberStatus;
    }[] = [];
    groups: { id: string; name: string; localId: string }[] = [];
    ignoredUserIds: string[] = [];
    ignoredGroupIds: string[] = [];

    constructor(public id: OrgID = "") {
        super();
    }
}

export interface ScimUserIdentity {
    active?: boolean;
    id?: string;
    userName?: string;
    emails?: { value: string; primary?: boolean; type?: string }[];
}

// Match the account lookup rules without changing a signed member address.
export function directoryEmailKey(email: string) {
    return email.trim().toLocaleLowerCase();
}

export function scimEmail(user: ScimUserIdentity) {
    const emails = user.emails;
    if (!Array.isArray(emails) || !emails.length) {
        return typeof user.userName === "string" && user.userName.includes("@") ? user.userName : "";
    }
    return emails.find((e) => e.primary)?.value || emails.find((e) => e.type === "work")?.value || emails[0].value;
}

export async function directoryLinks(storage: Storage, org: Org) {
    return (await readDirectoryRecord(storage, DirectoryLinks, org.id)) ?? new DirectoryLinks(org.id);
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

export class DirectoryStore implements DirectoryService {
    async revision({ id, revision }: { id: OrgID; revision: string }) {
        const marker = await readDirectoryRecord(this.storage, DirectoryRevision, id);
        return marker?.baseRevision === revision ? marker.revision : revision;
    }

    async invalidateSuspension(org: Org, accountId: string) {
        const links = await readDirectoryRecord(this.storage, DirectoryLinks, org.id);
        const link = links?.users.find((u) => u.accountId === accountId);
        if (links && link?.resume) {
            delete link.resume;
            await this.storage.save(links);
        }
    }

    constructor(protected storage: Storage) {}

    async managed(org: Org) {
        const config = await readDirectoryRecord(this.storage, DirectoryConnection, org.id);
        if (!config) return;
        const links = await directoryLinks(this.storage, org);
        return {
            inactive: new Set(config.syncMembers ? links.users.filter((u) => u.inactive).map((u) => u.email) : []),
            members: new Set(config.syncMembers ? links.users.map((u) => u.email) : []),
            groups: new Set(config.syncGroups ? links.groups.map((g) => g.name) : []),
        };
    }

    // Local deletions while sync is off must not transfer ownership to a
    // different member or group created later with the same email or name.
    async prune(org: Org) {
        const links = await readDirectoryRecord(this.storage, DirectoryLinks, org.id);
        if (!links) return;
        const members = new Map(org.members.map((m) => [m.localId, m]));
        const groups = new Map(org.groups.map((g) => [g.localId, g]));
        let changed = false;
        links.users = links.users.filter((link) => {
            const member = members.get(link.localId);
            if (!member || (link.accountId && member.accountId !== link.accountId)) {
                links.ignoredUserIds.push(link.id);
                changed = true;
                return false;
            }
            if (link.resume && member.status !== OrgMemberStatus.Suspended) {
                delete link.resume;
                changed = true;
            }
            if (member.email !== link.email || member.accountId !== link.accountId) {
                link.sourceEmail ??= link.email;
                link.email = member.email;
                link.accountId = member.accountId;
                delete link.resume;
                changed = true;
            }
            return true;
        });
        links.groups = links.groups.filter((link) => {
            const group = groups.get(link.localId);
            if (group) {
                if (link.name !== group.name) {
                    link.name = group.name;
                    changed = true;
                }
                return true;
            }
            links.ignoredGroupIds.push(link.id);
            changed = true;
            return false;
        });
        if (changed) await this.storage.save(links);
    }

    protected async settings(config: DirectoryConfig) {
        const activity = await readDirectoryRecord(this.storage, DirectoryActivity, config.id);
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
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, id);
        return config ? this.settings(config) : new DirectorySettings();
    }

    async disable(id: OrgID) {
        // Preserve resource IDs across a disable/re-enable cycle.
        await this.storage.delete(new DirectoryConfig(id));
    }

    async delete(id: OrgID) {
        await this.disable(id);
        await this.storage.delete(new ScimDirectory(id));
        await this.storage.delete(new DirectoryLinks(id));
        await this.storage.delete(new DirectoryActivity(id));
        await this.storage.delete(new DirectoryRevision(id));
    }
}
