import { Org } from "@padloc/core/src/org";
import { getOptional, Storage } from "@padloc/core/src/storage";
import { DirectoryConnection } from "./directory-store";
import { MigratingScimDirectory } from "@padloc/server/src/directory-migration";
import { runDatabaseMigration } from "@padloc/server/src/migrations";
import { legacyEmail } from "@padloc/server/src/scim-migration";
import { directoryLinks } from "./directory-links";
import { DirectoryChanges } from "./directory";
import { recordActivity, writeDirectory } from "./directory-writer";

export function finishDirectoryMigration(storage: Storage) {
    return runDatabaseMigration(storage, "directory-deactivations-v1", applyPendingDeactivations);
}

// Old servers stored inactive users without suspending their Space memberships.
async function applyPendingDeactivations(storage: Storage) {
    for (;;) {
        const pending = await storage.list(MigratingScimDirectory, {
            query: { path: "pendingDeactivations", value: true },
            limit: 100,
        });
        if (!pending.length) return;
        for (const { id } of pending) {
            const conflict = await writeDirectory(storage, async () => {
                const roster = await getOptional(storage, MigratingScimDirectory, id);
                if (!roster?.pendingDeactivations) return;
                const config = await getOptional(storage, DirectoryConnection, id);
                const org = await getOptional(storage, Org, id);
                let skipped = false;
                if (org && config?.provider === "scim" && config.syncMembers) {
                    const links = await directoryLinks(storage, org);
                    const changes = new DirectoryChanges(storage, org, config, links);
                    const linked = new Map(links.users.map((u) => [u.id, u]));
                    for (const user of roster.users) {
                        if (user.active !== false || !user.id) continue;
                        const link = linked.get(user.id);
                        if (!link) continue;
                        if (org.isOwner(link)) {
                            skipped = true;
                            continue;
                        }
                        await changes.upsertUser({ id: user.id, email: legacyEmail(user), active: false });
                    }
                    await changes.save();
                }
                delete roster.pendingDeactivations;
                await storage.save(roster);
                return skipped;
            });
            if (conflict)
                await recordActivity(storage, id, "Migration", {
                    error: { detail: "The Space owner cannot be suspended by directory sync." },
                });
        }
    }
}
