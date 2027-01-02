import { OrgID } from "@padloc/core/src/org";
import { Storable, Storage } from "@padloc/core/src/storage";
import { hasLegacyDirectory } from "./directory-migration";

// Community only needs the storage keys. Do not deserialize provider data
// or credentials when checking a database or deleting a Space.
class DirectoryRecord extends Storable {
    constructor(public id: OrgID = "", private readonly _kind = "directoryconfig") {
        super();
    }

    get kind() {
        return this._kind;
    }

    // Presence alone blocks startup, even if a saved credential is unreadable.
    fromJSON() {
        return this;
    }

    fromRaw() {
        return this;
    }
}

export async function assertDirectorySyncDisabled(storage: Storage) {
    const [active] = await storage.list(DirectoryRecord, { limit: 1 });
    if (active || (await hasLegacyDirectory(storage))) {
        throw new Error(
            "Cannot start the Community server while directory sync is enabled. " +
                "Start the Enterprise server and have each affected Space owner disable Directory Sync " +
                "in Space settings before switching to Community. No directory provider is required."
        );
    }
}

export async function deleteDirectoryData(storage: Storage, id: OrgID) {
    for (const kind of [
        "directoryconfig",
        "directorydata",
        "directorylinks",
        "directoryactivity",
        "directoryrevision",
    ]) {
        await storage.delete(new DirectoryRecord(id, kind));
    }
}
