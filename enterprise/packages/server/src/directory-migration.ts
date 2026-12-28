import { Org } from "@padloc/core/src/org";
import { Storage } from "@padloc/core/src/storage";
import { DirectoryConfig, directoryLinks, readDirectoryRecord, scimEmail } from "@padloc/server/src/directory";
import { MigratingScimDirectory } from "@padloc/server/src/directory-migration";
import { DirectoryChanges } from "./directory";
import { recordActivity, writeDirectory } from "./directory-writer";

// Old servers stored inactive users without suspending their Space
// memberships. Replay those lifecycle changes once before accepting traffic.
export async function finishDirectoryMigration(storage: Storage) {
    for (;;) {
        const pending = await storage.list(MigratingScimDirectory, {
            query: { path: "pendingDeactivations", value: true },
            limit: 100,
        });
        if (!pending.length) return;
        for (const { id } of pending) {
            const conflict = await writeDirectory(storage, async () => {
                const roster = await readDirectoryRecord(storage, MigratingScimDirectory, id);
                if (!roster?.pendingDeactivations) return;
                const config = await readDirectoryRecord(storage, DirectoryConfig, id);
                const org = await readDirectoryRecord(storage, Org, id);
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
                        await changes.upsertUser({ id: user.id, email: scimEmail(user), active: false });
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
