import type { Org } from "@padloc/core/src/org";

// A stale ID must never resolve to a different group that happens to have that name.
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function resolveGroupRoute(org: Org, segment: string) {
    if (segment === "new" || org.getGroupById(segment)) return segment;
    if (uuid.test(segment)) return;

    // Older links used the URL-encoded name. Canonicalize them once on navigation.
    return org.groups.find((group) => encodeURIComponent(group.name) === segment)?.id;
}
