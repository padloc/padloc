import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { OrgID } from "@padloc/core/src/org";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { Storage } from "@padloc/core/src/storage";
import { DirectoryConfig, DirectoryStore, readDirectoryRecord } from "@padloc/server/src/directory";

export class ScimDirectoryService extends DirectoryStore {
    constructor(storage: Storage, private readonly baseUrl: string) {
        super(storage);
    }

    private _settings(config: DirectoryConfig) {
        return Object.assign(new DirectorySettings(), {
            enabled: true,
            syncMembers: config.syncMembers,
            syncGroups: config.syncGroups,
            url: config.url,
            secretToken: bytesToBase64(config.secret),
        });
    }

    async get(id: OrgID) {
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, id);
        return config ? this._settings(config) : new DirectorySettings();
    }

    async update({ orgId, syncMembers, syncGroups }: UpdateDirectorySettingsParams) {
        let config = await readDirectoryRecord(this.storage, DirectoryConfig, orgId);
        if (!config) {
            config = new DirectoryConfig(orgId);
            config.secret = await getCryptoProvider().randomBytes(32);
            config.url = `${this.baseUrl.replace(/\/$/, "")}/${orgId}`;
        }
        config.syncMembers = syncMembers;
        config.syncGroups = syncGroups;
        await this.storage.save(config);
        return this._settings(config);
    }

    async rotate(id: OrgID) {
        const config = await this.storage.get(DirectoryConfig, id);
        config.secret = await getCryptoProvider().randomBytes(32);
        await this.storage.save(config);
        return this._settings(config);
    }
}
