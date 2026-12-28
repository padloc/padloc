import {
    directoryEmailKey,
    DirectoryConnection,
    DirectoryLinks,
    DirectoryRevision,
    directoryLinks,
    readDirectoryRecord,
} from "@padloc/server/src/directory";
import { Org, OrgMember, OrgMemberStatus, Group } from "@padloc/core/src/org";
import { Controller } from "@padloc/core/src/server";
import { getIdFromEmail, uuid } from "@padloc/core/src/util";
import { Auth } from "@padloc/core/src/auth";
import { Account } from "@padloc/core/src/account";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { Storage } from "@padloc/core/src/storage";
import {
    DirectorySubscriber,
    DirectoryUser,
    DirectoryGroup,
    DirectoryProvider,
    DirectorySnapshot,
} from "@padloc/core/src/directory";
import type { DirectoryAccountPolicy } from "./provisioning/directory";
import { recordActivity, writeDirectory } from "./directory-writer";

export class DirectoryConflict extends Err {
    constructor() {
        super(ErrorCode.BAD_REQUEST, "Directory change conflicts with an existing Space entry.");
    }
}

// A single, transaction-local view for push events, snapshot imports and
// scope changes. Provider IDs never appear on client-visible objects.
export class DirectoryChanges {
    private readonly members = new Map(this.org.members.map((m) => [directoryEmailKey(m.email), m]));
    private readonly groups = new Map(this.org.groups.map((g) => [g.name, g]));
    private readonly userLinks = new Map(this.links.users.map((u) => [u.id, u]));
    private readonly linkedEmails = new Set(this.links.users.map((u) => directoryEmailKey(u.email)));
    private readonly groupLinks = new Map(this.links.groups.map((g) => [g.id, g]));
    private readonly ignoredUsers = new Set(this.links.ignoredUserIds);
    private readonly ignoredGroups = new Set(this.links.ignoredGroupIds);
    private dirty = false;
    private linksChanged = false;

    constructor(
        private storage: Storage,
        readonly org: Org,
        readonly config: DirectoryConnection,
        private links: DirectoryLinks,
        private provisioning?: DirectoryAccountPolicy
    ) {}

    private async cancelInvites(email: string) {
        const ids = new Set(
            this.org.invites.filter((i) => directoryEmailKey(i.email) === directoryEmailKey(email)).map((i) => i.id)
        );
        if (!ids.size) return;
        this.org.invites = this.org.invites.filter((i) => !ids.has(i.id));
        const auth = await readDirectoryRecord(this.storage, Auth, await getIdFromEmail(email));
        if (auth) {
            auth.invites = auth.invites.filter((i) => !ids.has(i.id));
            await this.storage.save(auth);
        }
        this.dirty = true;
    }

    async upsertUser(user: DirectoryUser, previousEmail?: string) {
        if (!user.email || typeof user.active !== "boolean") throw new DirectoryConflict();
        const id =
            user.id ?? this.links.users.find((u) => u.email === (previousEmail || user.email))?.id ?? (await uuid());
        if (this.ignoredUsers.has(id)) return;
        let link = this.userLinks.get(id);
        if (link && directoryEmailKey(link.sourceEmail ?? link.email) !== directoryEmailKey(user.email))
            throw new DirectoryConflict();
        const key = directoryEmailKey(link?.email ?? user.email);
        let member = this.members.get(key);
        const email = member?.email ?? user.email.trim();
        if (!user.active && this.org.isOwner({ email })) throw new DirectoryConflict();
        if (this.config.syncMembers) {
            if (!link) {
                if (this.linkedEmails.has(key)) throw new DirectoryConflict();
                if (!member) {
                    member = new OrgMember({
                        name: user.name || email,
                        email,
                        status: OrgMemberStatus.Provisioned,
                        updated: new Date(),
                    });
                    this.org.members.push(member);
                    this.members.set(key, member);
                }
                member.localId ??= await uuid();
                link = { id, email, accountId: member.accountId, localId: member.localId };
                this.userLinks.set(id, link);
                this.linkedEmails.add(key);
                this.linksChanged = true;
                this.dirty = true;
            }
            if (!member || member.localId !== link.localId || (link.accountId && member.accountId !== link.accountId))
                throw new DirectoryConflict();
            if (user.name && member.name !== user.name) {
                member.name = user.name;
                this.dirty = true;
            }
            if (!user.active) {
                if (!link.inactive || member.status !== OrgMemberStatus.Suspended) {
                    // Store the previous status only if the directory caused
                    // this suspension. A local suspension has no resume state.
                    if (member.status !== OrgMemberStatus.Suspended) link.resume = member.status;
                    member.status = OrgMemberStatus.Suspended;
                    link.inactive = true;
                    this.linksChanged = true;
                    this.dirty = true;
                }
                await this.cancelInvites(email);
            } else if (link.inactive) {
                if (member.status === OrgMemberStatus.Suspended && link.resume) {
                    if (
                        link.resume === OrgMemberStatus.Provisioned ||
                        (member.accountId && member.updated >= this.org.minMemberUpdated)
                    ) {
                        member.status = link.resume;
                    }
                }
                delete link.inactive;
                this.linksChanged = true;
                delete link.resume;
                this.dirty = true;
            }
        }
        await this.provisioning?.userUpdated({ ...user, email }, this.org.id);
    }

    async removeUser(user: DirectoryUser) {
        const id = user.id ?? this.links.users.find((u) => u.email === user.email)?.id;
        if (!id) return;
        if (this.ignoredUsers.delete(id)) {
            this.linksChanged = this.dirty = true;
            return;
        }
        const link = this.userLinks.get(id);
        const key = directoryEmailKey(link?.email ?? user.email);
        const member = this.members.get(key);
        const email = member?.email ?? user.email;
        if (this.org.isOwner({ email })) throw new DirectoryConflict();
        if (link) {
            if (this.config.syncMembers && member) {
                if (link.localId !== member.localId || (link.accountId && member.accountId !== link.accountId))
                    throw new DirectoryConflict();
                await this.org.removeMember(member, false);
                this.members.delete(key);
                if (member.accountId) {
                    const account = await readDirectoryRecord(this.storage, Account, member.accountId);
                    if (account) {
                        account.orgs = account.orgs.filter((o) => o.id !== this.org.id);
                        await this.storage.save(account);
                    }
                }
                await this.cancelInvites(email);
            }
            this.linkedEmails.delete(key);
            this.userLinks.delete(id);
            this.linksChanged = true;
            this.dirty = true;
        }
        await this.provisioning?.userDeleted({ ...user, email }, this.org.id);
    }

    async upsertGroup(group: DirectoryGroup, previousName?: string) {
        if (!this.config.syncGroups) return;
        const id =
            group.id ?? this.links.groups.find((g) => g.name === (previousName || group.name))?.id ?? (await uuid());
        if (this.ignoredGroups.has(id)) return;
        let link = this.groupLinks.get(id);
        let local = link && this.groups.get(link.name);
        if (
            !group.name.trim() ||
            group.name === "new" ||
            (link && local?.localId !== link.localId) ||
            (this.groups.has(group.name) && local !== this.groups.get(group.name))
        )
            throw new DirectoryConflict();
        const refs = new Map<string, { email: string; accountId?: string }>();
        for (const user of group.members) {
            if (user.id && this.ignoredUsers.has(user.id)) continue;
            const binding = user.id && this.userLinks.get(user.id);
            const member = this.members.get(directoryEmailKey(binding ? binding.email : user.email));
            if (!member) {
                if (this.config.syncMembers) throw new DirectoryConflict();
                continue;
            }
            refs.set(member.email, { email: member.email, accountId: member.accountId });
        }
        if (!local || !link) {
            local = new Group({ name: group.name });
            local.localId = await uuid();
            this.org.groups.push(local);
            this.groups.set(group.name, local);
            link = { id, name: group.name, localId: local.localId };
            this.groupLinks.set(id, link);
            this.linksChanged = true;
            this.dirty = true;
        }
        if (local.name !== group.name) {
            this.groups.delete(local.name);
            link.name = local.name = group.name;
            this.linksChanged = true;
            this.groups.set(local.name, local);
            this.dirty = true;
        }
        if (
            local.members.length !== refs.size ||
            local.members.some((m) => !refs.has(m.email) || refs.get(m.email)?.accountId !== m.accountId)
        ) {
            local.members = [...refs.values()];
            this.dirty = true;
        }
    }

    removeGroup(group: DirectoryGroup) {
        const id = group.id ?? this.links.groups.find((g) => g.name === group.name)?.id;
        if (!id) return;
        if (this.ignoredGroups.delete(id)) this.linksChanged = this.dirty = true;
        const link = this.groupLinks.get(id);
        if (!link) return;
        if (this.config.syncGroups) {
            const local = this.groups.get(link.name);
            if (local?.localId !== link.localId) throw new DirectoryConflict();
            this.org.groups = this.org.groups.filter((g) => g !== local);
            this.groups.delete(link.name);
        }
        this.groupLinks.delete(id);
        this.linksChanged = true;
        this.dirty = true;
    }

    async snapshot(snapshot: DirectorySnapshot) {
        if (
            typeof snapshot.complete !== "boolean" ||
            snapshot.users.some(
                (u) => typeof u.id !== "string" || !u.id.trim() || typeof u.active !== "boolean" || !u.email?.trim()
            ) ||
            snapshot.groups.some(
                (g) => typeof g.id !== "string" || !g.id.trim() || !g.name?.trim() || !Array.isArray(g.memberIds)
            )
        )
            throw new DirectoryConflict();
        const users = new Map(snapshot.users.map((u) => [u.id, u]));
        const groups = new Map(snapshot.groups.map((g) => [g.id, g]));
        if (users.size !== snapshot.users.length || groups.size !== snapshot.groups.length)
            throw new DirectoryConflict();
        if (snapshot.complete) {
            for (const id of this.ignoredUsers)
                if (!users.has(id)) {
                    this.ignoredUsers.delete(id);
                    this.linksChanged = this.dirty = true;
                }
            for (const id of this.ignoredGroups)
                if (!groups.has(id)) {
                    this.ignoredGroups.delete(id);
                    this.linksChanged = this.dirty = true;
                }
            for (const link of this.groupLinks.values())
                if (!groups.has(link.id)) this.removeGroup({ ...link, members: [] });
            for (const link of this.userLinks.values())
                if (!users.has(link.id)) await this.removeUser({ ...link, active: false });
        }
        for (const user of users.values()) await this.upsertUser(user);
        for (const { id, name, memberIds } of groups.values()) {
            const members = memberIds.map((value) => {
                const user = users.get(value);
                if (user) return user;
                const known = !snapshot.complete && this.userLinks.get(value);
                if (!known) throw new DirectoryConflict();
                return { id: value, email: known.email, active: !known.inactive };
            });
            await this.upsertGroup({ id, name, members });
        }
    }

    async save(updateRevision = true) {
        if (!this.dirty) return false;
        if (this.linksChanged) {
            this.links.users = [...this.userLinks.values()];
            this.links.groups = [...this.groupLinks.values()];
            this.links.ignoredUserIds = [...this.ignoredUsers];
            this.links.ignoredGroupIds = [...this.ignoredGroups];
            await this.storage.save(this.links);
        }
        if (updateRevision) {
            const marker =
                (await readDirectoryRecord(this.storage, DirectoryRevision, this.org.id)) ??
                new DirectoryRevision(this.org.id);
            if (!marker.revision || marker.revision !== this.org.revision) marker.baseRevision = this.org.revision;
            this.org.updated = new Date();
            marker.revision = this.org.revision = await uuid();
            await this.storage.save(marker);
            await this.storage.save(this.org);
        }
        return true;
    }
}

export class DirectorySync implements DirectorySubscriber {
    constructor(
        public readonly controller: Controller,
        providers: DirectoryProvider[] = [],
        private provisioning?: DirectoryAccountPolicy
    ) {
        for (const provider of providers) provider.subscribe(this);
    }

    private apply(id: string, change: (changes: DirectoryChanges) => Promise<void> | void, connectionId?: string) {
        const storage = this.controller.server.storage;
        return writeDirectory(storage, async () => {
            const config = await readDirectoryRecord(storage, DirectoryConnection, id);
            if (!config || (connectionId !== undefined && connectionId !== config.connectionId)) return;
            const org = await storage.get(Org, id);
            const changes = new DirectoryChanges(
                this.controller.storage,
                org,
                config,
                await directoryLinks(storage, org),
                this.provisioning
            );
            await change(changes);
            return changes.save();
        });
    }

    async reconcile(id: string, connectionId: string, snapshot: DirectorySnapshot) {
        const storage = this.controller.server.storage;
        try {
            const changed = await this.apply(id, (changes) => changes.snapshot(snapshot), connectionId);
            if (changed !== undefined)
                await recordActivity(storage, id, "Reconcile", { changed, completedPoll: snapshot.complete });
        } catch (error) {
            await recordActivity(storage, id, "Reconcile", { error: { detail: "Directory reconciliation failed." } });
            throw error;
        }
    }

    async userCreated(user: DirectoryUser, id: string) {
        await this.apply(id, (c) => c.upsertUser(user));
    }
    async userUpdated(user: DirectoryUser, id: string, previousEmail?: string) {
        await this.apply(id, (c) => c.upsertUser(user, previousEmail));
    }
    async userDeleted(user: DirectoryUser, id: string) {
        await this.apply(id, (c) => c.removeUser(user));
    }
    async groupCreated(group: DirectoryGroup, id: string) {
        await this.apply(id, (c) => c.upsertGroup(group));
    }
    async groupUpdated(group: DirectoryGroup, id: string, previousName?: string) {
        await this.apply(id, (c) => c.upsertGroup(group, previousName));
    }
    async groupDeleted(group: DirectoryGroup, id: string) {
        await this.apply(id, (c) => c.removeGroup(group));
    }
}
