import { base64ToBytes } from "@padloc/core/src/encoding";
import { Org } from "@padloc/core/src/org";
import { OrgProvisioning } from "@padloc/core/src/provisioning";
import { Storage } from "@padloc/core/src/storage";
import { uuid } from "@padloc/core/src/util";
import {
    DirectoryConfig,
    DirectoryLinks,
    ScimDirectory,
    ScimUserIdentity,
    directoryEmailKey,
    readDirectoryRecord,
    scimEmail,
} from "./directory";
import { projectUser, projectGroup } from "./scim-data";

// Both editions migrate the roster. Only the enterprise server can apply
// pending suspensions, possibly on a later startup.
export class MigratingScimDirectory extends ScimDirectory<ScimUserIdentity, { id?: string; displayName: string }> {
    get kind() {
        return "scimdirectory";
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
    if (await readDirectoryRecord(storage, DirectoryLinks, org.id)) return;
    const links = new DirectoryLinks(org.id);
    const members = new Map(org.members.map((m) => [directoryEmailKey(m.email), m]));
    const groups = new Map(org.groups.map((g) => [g.name, g]));
    for (const user of roster.users) {
        const email = scimEmail(user);
        const member = members.get(directoryEmailKey(email));
        if (!user.id || !email || !member) continue;
        members.delete(directoryEmailKey(email));
        member.localId ??= await uuid();
        links.users.push({
            id: user.id,
            email: member.email,
            localId: member.localId,
            accountId: member.accountId,
        });
    }
    for (const group of roster.groups) {
        const local = groups.get(group.displayName);
        if (!group.id || !local) continue;
        groups.delete(group.displayName);
        local.localId ??= await uuid();
        links.groups.push({ id: group.id, name: local.name, localId: local.localId });
    }
    if (links.users.length || links.groups.length) await storage.save(org);
    await storage.save(links);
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
            let roster = await readDirectoryRecord(storage, MigratingScimDirectory, entry.orgId);
            if (!roster) {
                roster = new MigratingScimDirectory(
                    entry.orgId,
                    (scim.users || []).map(projectUser),
                    (scim.groups || []).map(projectGroup)
                );
                if (roster.users.some((user) => user.active === false)) roster.pendingDeactivations = true;
                await storage.save(roster);
            }
            const org = await readDirectoryRecord(storage, Org, entry.orgId);
            if (org) await migrateDirectoryLinks(storage, org, roster);
            entry.metaData = other;
            await storage.save(entry);
        }
    }
}
