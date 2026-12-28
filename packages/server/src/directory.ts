import { DirectoryService, DirectorySettings, DirectorySyncError } from "@padloc/core/src/directory";
import { AsBytes, base64ToBytes } from "@padloc/core/src/encoding";
import { ErrorCode } from "@padloc/core/src/error";
import { Org, OrgID } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { Storable, StorableConstructor, Storage } from "@padloc/core/src/storage";

// Both editions must be able to migrate, revoke and delete existing integrations.
// Only the enterprise provider can issue credentials or process directory events.
export class DirectoryConfig extends Storable {
    constructor(public id: OrgID = "") {
        super();
    }

    provider = "scim";
    syncMembers = true;
    syncGroups = true;
    url = "";

    @AsBytes()
    secret!: Uint8Array;
}

// Keep activity separate from credentials so a concurrent write can never
// undo token rotation or re-enable a disabled integration.
export class DirectoryActivity extends Storable {
    lastUpdate = "";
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
    users: { id: string; email: string }[] = [];
    groups: { id: string; name: string }[] = [];

    constructor(public id: OrgID = "") {
        super();
    }
}

interface UserIdentity {
    id?: string;
    userName?: string;
    emails?: { value: string; primary?: boolean; type?: string }[];
}

export function scimEmail(user: UserIdentity) {
    const emails = user.emails;
    if (!Array.isArray(emails) || !emails.length) {
        return typeof user.userName === "string" && user.userName.includes("@") ? user.userName : "";
    }
    return emails.find((e) => e.primary)?.value || emails.find((e) => e.type === "work")?.value || emails[0].value;
}

// Older installations have only the roster. Match once, before the first
// directory event or Space edit, and never infer ownership from names again.
export async function directoryLinks(storage: Storage, org: Org) {
    const existing = await readDirectoryRecord(storage, DirectoryLinks, org.id);
    if (existing) return existing;
    const links = new DirectoryLinks(org.id);
    const roster = await readDirectoryRecord(
        storage,
        ScimDirectory<UserIdentity, { id?: string; displayName: string }>,
        org.id
    );
    if (roster) {
        const members = new Set(org.members.map((m) => m.email));
        const groups = new Set(org.groups.map((g) => g.name));
        for (const user of roster.users) {
            const email = scimEmail(user);
            if (user.id && email && members.delete(email)) links.users.push({ id: user.id, email });
        }
        for (const group of roster.groups) {
            if (group.id && group.displayName && groups.delete(group.displayName)) {
                links.groups.push({ id: group.id, name: group.displayName });
            }
        }
    }
    await storage.save(links);
    return links;
}

export class DirectoryStore implements DirectoryService {
    constructor(protected storage: Storage) {}

    async managed(org: Org) {
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, org.id);
        if (!config) return;
        const links = await directoryLinks(this.storage, org);
        return {
            members: new Set(config.syncMembers ? links.users.map((u) => u.email) : []),
            groups: new Set(config.syncGroups ? links.groups.map((g) => g.name) : []),
        };
    }

    // Local deletions while sync is off must not transfer ownership to a
    // different member or group created later with the same email or name.
    async prune(org: Org) {
        const links = await readDirectoryRecord(this.storage, DirectoryLinks, org.id);
        if (!links) return;
        const members = new Set(org.members.map((m) => m.email));
        const groups = new Set(org.groups.map((g) => g.name));
        const count = links.users.length + links.groups.length;
        links.users = links.users.filter((u) => members.has(u.email));
        links.groups = links.groups.filter((g) => groups.has(g.name));
        if (links.users.length + links.groups.length !== count) await this.storage.save(links);
    }

    protected async settings(config: DirectoryConfig) {
        const activity = await readDirectoryRecord(this.storage, DirectoryActivity, config.id);
        return Object.assign(new DirectorySettings(), {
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
    }
}

// Read the old field only during migration. It is never accepted by the org API.
class LegacyOrg extends Org {
    get kind() {
        return "org";
    }

    directory?: {
        syncProvider: string;
        syncMembers?: boolean;
        syncGroups?: boolean;
        scim?: { secret?: string; secretToken?: string; url: string };
    } = undefined;
}

/** Run before either listener starts. Write the destination first so interrupted
 * migrations can resume without resetting newer settings or directory data. */
export async function migrateDirectories(storage: Storage) {
    for (;;) {
        const orgs = await storage.list(LegacyOrg, {
            query: {
                op: "or",
                queries: [
                    { path: "directory.syncProvider", value: "scim" },
                    { op: "not", query: { path: "directory.scim", value: null } },
                ],
            },
            limit: 100,
        });
        if (!orgs.length) break;
        for (const org of orgs) {
            const directory = org.directory!;
            if (directory.syncProvider === "scim" && !(await readDirectoryRecord(storage, DirectoryConfig, org.id))) {
                const config = new DirectoryConfig(org.id);
                const secret = directory.scim?.secret || directory.scim?.secretToken;
                if (!secret) {
                    throw new Error(`Missing SCIM credential for Space ${org.id}`);
                }
                config.secret = base64ToBytes(secret);
                config.url = directory.scim!.url;
                config.syncMembers = directory.syncMembers ?? true;
                config.syncGroups = directory.syncGroups ?? true;
                await storage.save(config);
            }
            delete org.directory;
            await storage.save(org);
        }
    }

    for (;;) {
        const entries = await storage.list(OrgProvisioning, {
            query: { op: "not", query: { path: "metaData.scim", value: null } },
            limit: 100,
        });
        if (!entries.length) break;
        for (const entry of entries) {
            const { scim, ...other } = entry.metaData;
            if (!(await readDirectoryRecord(storage, ScimDirectory, entry.orgId))) {
                await storage.save(new ScimDirectory(entry.orgId, scim.users, scim.groups));
            }
            const org = await readDirectoryRecord(storage, Org, entry.orgId);
            if (org) await directoryLinks(storage, org);
            entry.metaData = other;
            await storage.save(entry);
        }
    }
}
