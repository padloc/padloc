import { Serializable } from "./encoding";
import type { Org, OrgID } from "./org";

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
    memberIds: Set<string>;
    inactiveMemberIds: Set<string>;
    groupIds: Set<string>;
}

export interface DirectoryService {
    managed(orgId: OrgID): Promise<ManagedDirectoryEntries | undefined>;
    reconcile?(org: Org): Promise<boolean>;
    revision?(org: { id: OrgID; revision: string }): Promise<string>;
    invalidateSuspensions?(org: Org, recoveredAccountId?: string): Promise<void>;
    get(orgId: OrgID): Promise<DirectorySettings>;
    update?(params: UpdateDirectorySettingsParams): Promise<DirectorySettings>;
    rotate?(orgId: OrgID): Promise<DirectorySettings>;
    disable(orgId: OrgID): Promise<void>;
    delete(orgId: OrgID): Promise<void>;
}
