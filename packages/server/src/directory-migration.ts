import { AsBytes, base64ToBytes } from "@padloc/core/src/encoding";
import { Org, OrgID } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { getOptional, Storage } from "@padloc/core/src/storage";
import { emailKey } from "@padloc/core/src/util";
import { DirectoryConnection, DirectoryData, DirectoryLinks } from "./directory";
import { LegacyScimUser, legacyEmail, projectUser, projectGroup } from "./scim-migration";

class MigratingScimConfig extends DirectoryConnection {
    provider = "scim";
    url = "";

    @AsBytes()
    secret!: Uint8Array;
}

// Both editions migrate the roster. Only the enterprise server can apply
// pending suspensions, possibly on a later startup.
export class MigratingScimDirectory extends DirectoryData {
    constructor(
        id: OrgID = "",
        public users: LegacyScimUser[] = [],
        public groups: { id?: string; displayName: string }[] = []
    ) {
        super(id);
    }

    pendingDeactivations?: boolean = undefined;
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

// Match the original embedded roster to Space entries once. Subsequent
// changes use the persisted local IDs, even if a name or email is reused.
async function migrateDirectoryLinks(storage: Storage, org: Org, roster: MigratingScimDirectory) {
    if (await getOptional(storage, DirectoryLinks, org.id)) return;
    const links = new DirectoryLinks(org.id);
    const members = new Map(org.members.map((m) => [emailKey(m.email), m]));
    const groups = new Map(org.groups.map((g) => [g.name, g]));
    for (const user of roster.users) {
        const email = legacyEmail(user);
        const member = members.get(emailKey(email));
        if (!user.id || !email || !member) continue;
        members.delete(emailKey(email));
        links.users.push({
            id: user.id,
            email: member.email,
            memberId: member.id,
            accountId: member.accountId,
        });
    }
    for (const group of roster.groups) {
        const local = groups.get(group.displayName);
        if (!group.id || !local) continue;
        groups.delete(group.displayName);
        links.groups.push({ id: group.id, name: local.name, groupId: local.id });
    }
    await storage.save(links);
}

/** Run before either listener starts. Write the destination first so interrupted
 * migrations can resume without resetting newer settings or directory data. */
export async function migrateDirectorySettings(storage: Storage) {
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
            if (directory.syncProvider === "scim" && !(await getOptional(storage, DirectoryConnection, org.id))) {
                const config = new MigratingScimConfig(org.id);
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
}

export async function migrateDirectoryRosters(storage: Storage) {
    for (;;) {
        const entries = await storage.list(OrgProvisioning, {
            query: { op: "not", query: { path: "metaData.scim", value: null } },
            limit: 100,
        });
        if (!entries.length) break;
        for (const entry of entries) {
            const { scim, ...other } = entry.metaData;
            let roster = await getOptional(storage, MigratingScimDirectory, entry.orgId);
            if (!roster) {
                roster = new MigratingScimDirectory(
                    entry.orgId,
                    (scim.users || []).map(projectUser),
                    (scim.groups || []).map(projectGroup)
                );
                if (roster.users.some((user) => user.active === false)) roster.pendingDeactivations = true;
                await storage.save(roster);
            }
            const org = await getOptional(storage, Org, entry.orgId);
            if (org) await migrateDirectoryLinks(storage, org, roster);
            entry.metaData = other;
            await storage.save(entry);
        }
    }
}
