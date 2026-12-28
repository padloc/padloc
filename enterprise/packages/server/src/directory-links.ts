import { Org } from "@padloc/core/src/org";
import { getOptional, Storage } from "@padloc/core/src/storage";
import { DirectoryLinks } from "@padloc/server/src/directory";

// A Space may have been edited in Community or with a scope turned off.
// Resolve local IDs before applying any provider change, including the first
// replay after reconnecting. Never rebind a deleted entry by name or email.
export async function directoryLinks(storage: Storage, org: Org) {
    const links = await getOptional(storage, DirectoryLinks, org.id);
    if (!links) return new DirectoryLinks(org.id);
    const members = new Map(org.members.map((m) => [m.id, m]));
    const groups = new Map(org.groups.map((g) => [g.id, g]));
    let changed = false;
    links.users = links.users.filter((link) => {
        const member = members.get(link.memberId);
        if (!member || (link.accountId && member.accountId !== link.accountId)) {
            links.ignoredUserIds.push(link.id);
            changed = true;
            return false;
        }
        if (member.email !== link.email || member.accountId !== link.accountId) {
            link.sourceEmail ??= link.email;
            link.email = member.email;
            link.accountId = member.accountId;
            delete link.resume;
            changed = true;
        }
        return true;
    });
    links.groups = links.groups.filter((link) => {
        const group = groups.get(link.groupId);
        if (group) {
            if (link.name !== group.name) {
                link.name = group.name;
                changed = true;
            }
            return true;
        }
        links.ignoredGroupIds.push(link.id);
        changed = true;
        return false;
    });
    if (changed) await storage.save(links);
    return links;
}
