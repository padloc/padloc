import { DirectoryConfig, DirectoryLinks, directoryLinks, readDirectoryRecord } from "@padloc/server/src/directory";
import { Org, OrgMember, OrgMemberStatus, Group } from "@padloc/core/src/org";
import { Controller } from "@padloc/core/src/server";
import { getIdFromEmail, uuid } from "@padloc/core/src/util";
import { Auth } from "@padloc/core/src/auth";
import { Account } from "@padloc/core/src/account";
import { DirectorySubscriber, DirectoryUser, DirectoryGroup, DirectoryProvider } from "@padloc/core/src/directory";

export function groupMembers(org: Org, emails: Set<string>) {
    return org.members.filter((m) => emails.has(m.email)).map(({ email, accountId }) => ({ email, accountId }));
}

export class DirectoryConflict extends Error {}

export class DirectorySync implements DirectorySubscriber {
    constructor(public readonly controller: Controller, providers: DirectoryProvider[] = []) {
        for (const provider of providers) provider.subscribe(this);
    }

    private async _context(id: string) {
        const { storage } = this.controller;
        const config = await readDirectoryRecord(storage, DirectoryConfig, id);
        if (!config) return;
        const org = await storage.get(Org, id);
        const links = await directoryLinks(storage, org);
        return { config, org, links };
    }

    private async _save(org: Org, links: DirectoryLinks) {
        await this.controller.storage.save(links);
        await this.controller.updateMetaData(org);
        await this.controller.storage.save(org);
    }

    async userCreated(user: DirectoryUser, orgId: string) {
        const context = await this._context(orgId);
        if (!context?.config.syncMembers) return;
        const { org, links } = context;
        if (links.users.some((u) => u.email === user.email)) throw new DirectoryConflict();
        // An existing Space member with this email can be linked without
        // replacing their account, role, suspension, or vault permissions.
        const existing = org.getMember(user);
        if (!existing) {
            org.members.push(
                new OrgMember({
                    name: user.name || user.email,
                    email: user.email,
                    status: OrgMemberStatus.Provisioned,
                    updated: new Date(),
                })
            );
        } else if (user.name) {
            existing.name = user.name;
        }
        links.users.push({ id: user.id || (await uuid()), email: user.email });
        await this._save(org, links);
    }

    async userUpdated(user: DirectoryUser, orgId: string, previousEmail?: string) {
        const context = await this._context(orgId);
        if (!context?.config.syncMembers) return;
        const { org, links } = context;
        const link = links.users.find((u) => (user.id ? u.id === user.id : u.email === (previousEmail || user.email)));
        if (!link) return;
        if (link.email !== user.email) throw new DirectoryConflict();
        const member = org.getMember(link);
        if (!member || !user.name || member.name === user.name) return;
        // The signed timestamp belongs to the member's key and role, not their display name.
        member.name = user.name;
        await this.controller.updateMetaData(org);
        await this.controller.storage.save(org);
    }

    async userDeleted(user: DirectoryUser, orgId: string) {
        const context = await this._context(orgId);
        if (!context) return;
        const { org, links, config } = context;
        const link = links.users.find((u) => (user.id ? u.id === user.id : u.email === user.email));
        if (!link) return;
        const member = org.getMember(link);
        links.users = links.users.filter((u) => u !== link);
        if (!config.syncMembers || !member) return this.controller.storage.save(links);
        if (org.isOwner(member)) throw new DirectoryConflict();
        await org.removeMember(member, false);
        if (member.accountId) {
            const account = await readDirectoryRecord(this.controller.storage, Account, member.accountId);
            if (account) {
                account.orgs = account.orgs.filter((o) => o.id !== orgId);
                await this.controller.storage.save(account);
            }
        }
        const invite = org.invites.find((i) => i.email === member.email);
        if (invite) {
            org.removeInvite(invite);
            const auth = await readDirectoryRecord(this.controller.storage, Auth, await getIdFromEmail(member.email));
            if (auth) {
                auth.invites = auth.invites.filter((i) => i.id !== invite.id);
                await this.controller.storage.save(auth);
            }
        }
        await this._save(org, links);
    }

    async groupCreated(group: DirectoryGroup, orgId: string) {
        const context = await this._context(orgId);
        if (!context?.config.syncGroups) return;
        const { org, links } = context;
        if (org.getGroup(group.name)) throw new DirectoryConflict();
        org.groups.push(new Group({ name: group.name, members: this._members(org, group) }));
        links.groups.push({ id: group.id || (await uuid()), name: group.name });
        await this._save(org, links);
    }

    private _members(org: Org, group: DirectoryGroup) {
        return groupMembers(org, new Set(group.members.map((m) => m.email)));
    }

    async groupUpdated(group: DirectoryGroup, orgId: string, previousName?: string) {
        const context = await this._context(orgId);
        if (!context?.config.syncGroups) return;
        const { org, links } = context;
        const link = links.groups.find((g) => (group.id ? g.id === group.id : g.name === (previousName || group.name)));
        if (!link) return this.groupCreated(group, orgId);
        const existing = org.getGroup(link.name);
        if (!existing || (link.name !== group.name && org.getGroup(group.name))) throw new DirectoryConflict();
        link.name = existing.name = group.name;
        existing.members = this._members(org, group);
        await this._save(org, links);
    }

    async groupDeleted(group: DirectoryGroup, orgId: string) {
        const context = await this._context(orgId);
        if (!context) return;
        const { org, links, config } = context;
        const link = links.groups.find((g) => (group.id ? g.id === group.id : g.name === group.name));
        if (!link) return;
        links.groups = links.groups.filter((g) => g !== link);
        if (!config.syncGroups) return this.controller.storage.save(links);
        org.groups = org.groups.filter((g) => g.name !== link.name);
        await this._save(org, links);
    }
}
