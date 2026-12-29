import { Org } from "@padloc/core/src/org";
import { Storage, inTransaction } from "@padloc/core/src/storage";
import { uuid } from "@padloc/core/src/util";
import { DIRECTORY_SETTINGS_MIGRATION, migrateDirectorySettings, migrateDirectoryRosters } from "./directory-migration";
import { runDatabaseMigration } from "./migrations";

// Ordinary Space writes drop the legacy credentials. Extract them before
// assigning IDs, then bind the old roster to those IDs before serving traffic.
export async function migrateSpaces(storage: Storage) {
    await runDatabaseMigration(storage, DIRECTORY_SETTINGS_MIGRATION, migrateDirectorySettings);
    await runDatabaseMigration(storage, "member-and-group-ids", migrateEntryIds);
    await runDatabaseMigration(storage, "directory-rosters-v1", migrateDirectoryRosters);
}

// Include Spaces that never used a directory.
async function migrateEntryIds(storage: Storage) {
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
}
