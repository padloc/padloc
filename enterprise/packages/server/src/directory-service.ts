import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { Org, OrgID } from "@padloc/core/src/org";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { getOptional, Storage } from "@padloc/core/src/storage";
import { DirectoryConnection, DirectoryStore } from "@padloc/server/src/directory";
import { directoryLinks } from "./directory-links";
import { ScimConfig, ScimDirectory, scimEmail } from "./scim-data";

import type { ScimUser, ScimGroup } from "./scim";
import { DirectoryChanges, DirectoryConflict } from "./directory";

export class ScimDirectoryService extends DirectoryStore {
    constructor(storage: Storage, private readonly baseUrl: string) {
        super(storage);
    }

    async get(id: OrgID) {
        const config = await getOptional(this.storage, ScimConfig, id);
        return config ? this.scimSettings(config) : new DirectorySettings();
    }

    private async scimSettings(config: ScimConfig) {
        const settings = await super.settings(config);
        if (config.provider !== "scim") return settings;
        settings.canRotate = true;
        settings.url = config.url;
        settings.secretToken = bytesToBase64(config.secret);
        return settings;
    }

    async update({ orgId, syncMembers, syncGroups }: UpdateDirectorySettingsParams) {
        let config = await getOptional(this.storage, ScimConfig, orgId);
        if (!config) {
            config = new ScimConfig(orgId);
            config.secret = await getCryptoProvider().randomBytes(32);
            config.url = `${this.baseUrl.replace(/\/$/, "")}/${orgId}`;
        }
        if (config.provider !== "scim") throw new DirectoryConflict();
        config.syncMembers = syncMembers;
        config.syncGroups = syncGroups;
        await this.storage.save(config);
        return this.scimSettings(config);
    }

    // Scope changes replay all known entries, including resources created
    // while their scope was off. Absence from a cached roster is not a delete.
    async reconcile(org: Org) {
        const config = await getOptional(this.storage, DirectoryConnection, org.id);
        if (config?.provider !== "scim") return false;
        const roster = await getOptional(this.storage, ScimDirectory<ScimUser, ScimGroup>, org.id);
        if (!roster) return false;
        const changes = new DirectoryChanges(this.storage, org, config, await directoryLinks(this.storage, org));
        await changes.snapshot({
            complete: false,
            users: roster.users.flatMap((user) =>
                user.id && scimEmail(user)
                    ? [{ id: user.id, email: scimEmail(user), name: user.name?.formatted, active: user.active ?? true }]
                    : []
            ),
            groups: roster.groups.flatMap((group) =>
                group.id && group.displayName
                    ? [{ id: group.id, name: group.displayName, memberIds: (group.members || []).map((m) => m.value) }]
                    : []
            ),
        });
        return changes.save(false);
    }

    async rotate(id: OrgID) {
        const config = await this.storage.get(ScimConfig, id);
        if (config.provider !== "scim") throw new DirectoryConflict();
        config.secret = await getCryptoProvider().randomBytes(32);
        await this.storage.save(config);
        return this.scimSettings(config);
    }
}
