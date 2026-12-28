import { DirectoryService, DirectorySettings } from "@padloc/core/src/directory";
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

export class DirectoryStore implements DirectoryService {
    constructor(protected storage: Storage) {}

    async get(id: OrgID) {
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, id);
        const settings = new DirectorySettings();
        if (config) {
            settings.enabled = true;
            settings.syncMembers = config.syncMembers;
            settings.syncGroups = config.syncGroups;
        }
        return settings;
    }

    async disable(id: OrgID) {
        // Preserve resource IDs across a disable/re-enable cycle.
        await this.storage.delete(new DirectoryConfig(id));
    }

    async delete(id: OrgID) {
        await this.disable(id);
        await this.storage.delete(new ScimDirectory(id));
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
            entry.metaData = other;
            await storage.save(entry);
        }
    }
}
