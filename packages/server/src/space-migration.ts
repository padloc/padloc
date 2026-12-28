import { Org } from "@padloc/core/src/org";
import { getOptional, Storable, Storage, inTransaction } from "@padloc/core/src/storage";
import { uuid } from "@padloc/core/src/util";
import { migrateDirectorySettings, migrateDirectoryRosters } from "./directory-migration";

// Ordinary Space writes drop the legacy credentials. Extract them before
// assigning IDs, then bind the old roster to those IDs before serving traffic.
export async function migrateSpaces(storage: Storage) {
    await migrateDirectorySettings(storage);
    await migrateEntryIds(storage);
    await migrateDirectoryRosters(storage);
}

class SpaceMigration extends Storable {
    id = "member-and-group-ids";
}

// Include Spaces that never used a directory. Only mark the scan complete
// after every ID is durable, so a restart can safely resume the migration.
export async function migrateEntryIds(storage: Storage) {
    const migration = new SpaceMigration();
    if (await getOptional(storage, SpaceMigration, migration.id)) return;
    const limit = 100;
    for (let offset = 0; ; offset += limit) {
        const spaces = await storage.list(Org, { orderBy: "id", limit, offset });
        for (const space of spaces) {
            if (space.members.every((m) => m.id) && space.groups.every((g) => g.id)) continue;
            await inTransaction(storage, async () => {
                const org = await storage.get(Org, space.id);
                for (const entry of [...org.members, ...org.groups]) entry.id ||= await uuid();
                await storage.save(org);
            });
        }
        if (spaces.length < limit) break;
    }
    await storage.save(migration);
}
