import { ManagedDirectoryEntries, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { Org, OrgID } from "@padloc/core/src/org";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { Storage } from "@padloc/core/src/storage";
import {
    DirectoryConfig,
    DirectoryStore,
    directoryLinks,
    readDirectoryRecord,
    ScimDirectory,
    scimEmail,
} from "@padloc/server/src/directory";

import type { ScimUser, ScimGroup } from "./scim";
import { groupMembers } from "./directory";

export class ScimDirectoryService extends DirectoryStore {
    constructor(storage: Storage, private readonly baseUrl: string) {
        super(storage);
    }

    protected async settings(config: DirectoryConfig) {
        const settings = await super.settings(config);
        settings.url = config.url;
        settings.secretToken = bytesToBase64(config.secret);
        return settings;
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
        return this.settings(config);
    }

    // A provider may only send deltas after reconnecting. Reapply the last
    // known roster to linked entries before locking their fields again.
    async restore(org: Org, { members, groups }: ManagedDirectoryEntries) {
        if (!members.size && !groups.size) return;
        const roster = await readDirectoryRecord(this.storage, ScimDirectory<ScimUser, ScimGroup>, org.id);
        if (!roster) return;
        const links = await directoryLinks(this.storage, org);
        const users = new Map(roster.users.map((user) => [user.id, user]));
        for (const link of links.users) {
            if (!members.has(link.email)) continue;
            const member = org.getMember(link);
            const name = users.get(link.id)?.name?.formatted;
            if (member && name) member.name = name;
        }
        const byId = new Map(roster.groups.map((group) => [group.id, group]));
        for (const link of links.groups) {
            if (!groups.has(link.name)) continue;
            const group = org.getGroup(link.name);
            const remote = byId.get(link.id);
            if (!group || !remote) continue;
            const emails = new Set<string>();
            for (const { value } of remote.members || []) {
                const user = users.get(value);
                if (user) emails.add(scimEmail(user));
            }
            group.members = groupMembers(org, emails);
        }
    }

    async rotate(id: OrgID) {
        const config = await this.storage.get(DirectoryConfig, id);
        config.secret = await getCryptoProvider().randomBytes(32);
        await this.storage.save(config);
        return this.settings(config);
    }
}
