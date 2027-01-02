import { getOptional, Storable, Storage } from "@padloc/core/src/storage";

/** A completed migration, identified by a stable name shared across server editions. */
export class DatabaseMigration extends Storable {
    constructor(public id = "") {
        super();
    }
}

/**
 * Run before serving traffic. Each migration must be safe to resume if startup
 * stops after a partial write or before the completion marker is saved.
 */
export async function runDatabaseMigration(storage: Storage, id: string, migrate: (storage: Storage) => Promise<void>) {
    if (await getOptional(storage, DatabaseMigration, id)) return;
    await migrate(storage);
    await storage.save(new DatabaseMigration(id));
}
