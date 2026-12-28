import { Serializable } from "./encoding";
import type { Org, OrgID } from "./org";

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

/** Only these preferences can be supplied by a client. */
export class UpdateDirectorySettingsParams extends Serializable {
    orgId: OrgID = "";
    syncMembers = true;
    syncGroups = true;

    constructor(values: Partial<UpdateDirectorySettingsParams> = {}) {
        super();
        Object.assign(this, values);
    }
}

export interface DirectorySyncError {
    time: string;
    operation: string;
    status?: number;
    detail: string;
}

/** Returned only by the directory management API. Never part of AppState. */
export class DirectorySettings extends Serializable {
    provider = "";
    connectionId = "";
    canRotate = false;
    enabled = false;
    syncMembers = false;
    syncGroups = false;
    url = "";
    secretToken = "";
    lastUpdate = "";
    lastAttempt = "";
    lastOperation = "";
    lastOutcome: "" | "changed" | "unchanged" | "error" = "";
    lastPoll = "";
    recentErrors: DirectorySyncError[] = [];
}

export interface ManagedDirectoryEntries {
    members: Set<string>;
    inactive: Set<string>;
    groups: Set<string>;
}

export interface DirectoryService {
    managed(org: Org): Promise<ManagedDirectoryEntries | undefined>;
    reconcile?(org: Org): Promise<boolean>;
    revision?(org: { id: OrgID; revision: string }): Promise<string>;
    invalidateSuspension?(org: Org, accountId: string): Promise<void>;
    prune(org: Org): Promise<void>;
    get(orgId: OrgID): Promise<DirectorySettings>;
    update?(params: UpdateDirectorySettingsParams): Promise<DirectorySettings>;
    rotate?(orgId: OrgID): Promise<DirectorySettings>;
    disable(orgId: OrgID): Promise<void>;
    delete(orgId: OrgID): Promise<void>;
}
