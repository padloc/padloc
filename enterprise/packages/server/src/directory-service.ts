import { UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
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
import { recordActivity, writeDirectory } from "./directory-writer";
import { DirectoryChanges, DirectoryConflict } from "./directory";

export class ScimDirectoryService extends DirectoryStore {
    constructor(storage: Storage, private readonly baseUrl: string) {
        super(storage);
    }

    protected async settings(config: DirectoryConfig) {
        const settings = await super.settings(config);
        if (config.provider !== "scim") return settings;
        settings.canRotate = true;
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
        if (config.provider !== "scim") throw new DirectoryConflict();
        config.syncMembers = syncMembers;
        config.syncGroups = syncGroups;
        await this.storage.save(config);
        return this.settings(config);
    }

    // Old servers stored inactive users without suspending their Space
    // memberships. Replay those lifecycle changes once before accepting traffic.
    async finishMigration() {
        for (;;) {
            const pending = await this.storage.list(ScimDirectory, {
                query: { path: "pendingDeactivations", value: true },
                limit: 100,
            });
            if (!pending.length) return;
            for (const { id } of pending) {
                const conflict = await writeDirectory(this.storage, async () => {
                    const roster = await readDirectoryRecord(this.storage, ScimDirectory<ScimUser, ScimGroup>, id);
                    if (!roster?.pendingDeactivations) return;
                    const config = await readDirectoryRecord(this.storage, DirectoryConfig, id);
                    const org = await readDirectoryRecord(this.storage, Org, id);
                    let skipped = false;
                    if (org && config?.provider === "scim" && config.syncMembers) {
                        const links = await directoryLinks(this.storage, org);
                        const changes = new DirectoryChanges(this.storage, org, config, links);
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
                    roster.pendingDeactivations = false;
                    await this.storage.save(roster);
                    return skipped;
                });
                if (conflict)
                    await recordActivity(this.storage, id, "Migration", {
                        error: { detail: "The Space owner cannot be suspended by directory sync." },
                    });
            }
        }
    }

    // Scope changes replay all known entries, including resources created
    // while their scope was off. Absence from a cached roster is not a delete.
    async reconcile(org: Org) {
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, org.id);
        if (config?.provider !== "scim") return false;
        const roster = await readDirectoryRecord(this.storage, ScimDirectory<ScimUser, ScimGroup>, org.id);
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
        const config = await this.storage.get(DirectoryConfig, id);
        if (config.provider !== "scim") throw new DirectoryConflict();
        config.secret = await getCryptoProvider().randomBytes(32);
        await this.storage.save(config);
        return this.settings(config);
    }
}
