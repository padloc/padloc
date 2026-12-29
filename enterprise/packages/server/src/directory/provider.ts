import type { OrgID } from "@padloc/core/src/org";

export interface DirectoryUser {
    id?: string;
    externalId?: string;
    email: string;
    active: boolean;
    name?: string;
}

export interface DirectoryGroup {
    id?: string;
    externalId?: string;
    name: string;
    members: DirectoryUser[];
}

// Both push and pull adapters produce stable resource identities. Only a
// complete snapshot is authoritative for entries absent from the source.
export interface DirectorySnapshot {
    complete: boolean;
    users: (DirectoryUser & { id: string })[];
    groups: { id: string; name: string; memberIds: string[] }[];
}

export interface DirectorySubscriber {
    userCreated(user: DirectoryUser, orgId: OrgID): Promise<void>;
    userUpdated(user: DirectoryUser, orgId: OrgID, previousEmail?: string): Promise<void>;
    userDeleted(user: DirectoryUser, orgId: OrgID): Promise<void>;

    groupCreated(group: DirectoryGroup, orgId: OrgID): Promise<void>;
    groupUpdated(group: DirectoryGroup, orgId: OrgID, previousName?: string): Promise<void>;
    groupDeleted(group: DirectoryGroup, orgId: OrgID): Promise<void>;
}

export interface DirectoryProvider {
    subscribe(sub: DirectorySubscriber): void;
}

// This policy is called by the shared writer after validating Space ownership.
// It must never subscribe directly to a protocol adapter.
export type DirectoryAccountPolicy = Pick<DirectorySubscriber, "userUpdated" | "userDeleted">;
