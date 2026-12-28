import { Storage } from "@padloc/core/src/storage";
import { Config, ConfigParam } from "@padloc/core/src/config";
import { Org, OrgID } from "@padloc/core/src/org";
import { DirectoryProvider, DirectorySubscriber, DirectoryUser, DirectoryGroup } from "@padloc/core/src/directory";
import { IncomingMessage, ServerResponse } from "http";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { base64ToBytes } from "@padloc/core/src/encoding";
import { setPath, uuid } from "@padloc/core/src/util";
import { createRequestServer, readJsonObject } from "@padloc/server/src/transport/http";
import { DirectoryConflict } from "./directory";
import {
    DirectoryActivity,
    DirectoryConfig,
    ScimDirectory,
    readDirectoryRecord,
    scimEmail,
} from "@padloc/server/src/directory";

export class ScimServerConfig extends Config {
    @ConfigParam()
    url = "http://localhost:5000";
    @ConfigParam("number")
    port: number = 5000;
}

interface ScimUserEmail {
    value: string;
    type: "work" | "home" | "other";
    primary?: boolean;
}

interface ScimUserName {
    formatted: string;
    givenName?: string;
    familyName?: string;
}

export interface ScimUser {
    id?: string;
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"];
    externalId?: string;
    userName?: string;
    active: boolean;
    meta: {
        resourceType: "User";
        created: string;
        lastModified: string;
        location: string;
        version?: string;
    };
    name: ScimUserName;
    displayName?: string;
    emails?: ScimUserEmail[];
}

interface ScimUserPatchOperation {
    op: "replace" | "Replace";
    path?:
        | "userName"
        | "name.formatted"
        | "name.givenName"
        | "name.familyName"
        | "active"
        | "name"
        | "emails"
        | "displayName"
        | "externalId";
    value: any;
}

interface ScimUserPatch {
    Operations: ScimUserPatchOperation[];
}

interface ScimGroupMember {
    $ref: string | null;
    value: string;
    display?: string;
}

export interface ScimGroup {
    id?: string;
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"];
    externalId?: string;
    displayName: string;
    meta: {
        resourceType: "Group";
        created: string;
        lastModified: string;
        location: string;
        version?: string;
    };
    members: ScimGroupMember[];
}

interface ScimGroupPatchOperation {
    op: "replace" | "Replace" | "add" | "Add" | "remove" | "Remove";
    path?: "displayName" | "members";
    value: any;
}

interface ScimGroupPatch {
    schemas: string[];
    Operations: ScimGroupPatchOperation[];
}

type ScimOrg = ScimDirectory<ScimUser, ScimGroup>;

interface ScimWrite {
    config: DirectoryConfig;
    scimOrg: ScimOrg;
    objectId?: string;
    body?: object;
}

// Only fixed, public protocol messages can be sent to a client or retained in
// directory settings. Never include request data or arbitrary exception text.
class ScimWriteError extends Error {
    constructor(public status: number, detail: string) {
        super(detail);
    }
}

interface ScimError {
    schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"];
    status: number;
    scimType?: string;
    detail: string;
}

interface ScimListResponse {
    // NOTE: This isn't part of the RFC spec, but Azure fails without it
    id: string;
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"];
    totalResults: number;
    Resources: (ScimGroup | ScimUser)[];
    startIndex: number;
    itemsPerPage: number;
}

export class ScimServer implements DirectoryProvider {
    private _subscribers: DirectorySubscriber[] = [];
    private readonly _activityWrites = new Map<OrgID, Promise<void>>();

    constructor(public readonly config: ScimServerConfig, public readonly storage: Storage) {}

    subscribe(sub: DirectorySubscriber) {
        this._subscribers.push(sub);
    }

    async init() {
        await this._startScimServer();
    }

    private async _getScimOrg(id: OrgID): Promise<ScimOrg> {
        const roster = await readDirectoryRecord(this.storage, ScimDirectory<ScimUser, ScimGroup>, id);
        // Keep rejected operations from mutating a roster held in memory.
        return roster
            ? new ScimDirectory(id, structuredClone(roster.users), structuredClone(roster.groups))
            : new ScimDirectory(id);
    }

    private async _authorize(id: OrgID, token: string, response: ServerResponse) {
        if (!(await readDirectoryRecord(this.storage, Org, id))) {
            return this._sendErrorResponse(response, 404, "No Space exists with this ID.");
        }
        const config = await readDirectoryRecord(this.storage, DirectoryConfig, id);
        if (config?.provider !== "scim" || !config.secret?.length) {
            return this._sendErrorResponse(response, 400, "SCIM has not been configured for this org.");
        }
        try {
            if (await getCryptoProvider().timingSafeEqual(config.secret, base64ToBytes(token))) {
                return config;
            }
        } catch {
            // Malformed tokens are invalid credentials.
        }
        return this._sendErrorResponse(response, 401, "Invalid SCIM Secret Token");
    }

    private _toDirectoryUser(user: ScimUser): DirectoryUser {
        return {
            id: user.id,
            email: scimEmail(user),
            name: user.name?.formatted,
            active: user.active,
            externalId: user.externalId,
        };
    }

    private _toDirectoryGroup(org: ScimOrg, group: ScimGroup): DirectoryGroup {
        const members = [];
        for (const { value } of group.members || []) {
            const user = org.users.find((user) => user.id === value);
            if (user) {
                members.push(this._toDirectoryUser(user));
            }
        }
        return {
            id: group.id,
            name: group.displayName,
            members,
        };
    }

    private _validateScimUser(user: ScimUser) {
        if (
            user.emails !== undefined &&
            (!Array.isArray(user.emails) || user.emails.some((email) => typeof email?.value !== "string"))
        ) {
            return "Invalid user emails";
        }
        if (!scimEmail(user)) {
            return "User must contain email";
        }

        if (typeof user.name?.formatted !== "string" || !user.name.formatted) {
            return "User must contain name.formatted";
        }

        return null;
    }

    private _validateScimUserPatchData(patchData: ScimUserPatch) {
        if (!patchData || !Array.isArray(patchData.Operations) || patchData.Operations.length === 0) {
            return "No operations detected";
        }

        const supportedPaths = new Set([
            "userName",
            "name",
            "name.formatted",
            "name.givenName",
            "name.familyName",
            "active",
            "emails",
            "displayName",
            "externalId",
        ]);
        for (const operation of patchData.Operations) {
            if (!operation || typeof operation.op !== "string" || operation.op.toLowerCase() !== "replace") {
                return "Only replace operations are supported";
            }

            if (operation.path !== undefined) {
                if (!supportedPaths.has(operation.path)) {
                    return "Unsupported user attribute path";
                }
            } else {
                if (!operation.value || typeof operation.value !== "object" || Array.isArray(operation.value)) {
                    return "Pathless replace operations must contain an object";
                }
                if (Object.keys(operation.value).some((path) => !supportedPaths.has(path))) {
                    return "Unsupported user attribute path";
                }
            }
        }

        return null;
    }

    private _validateScimGroup(group: ScimGroup) {
        if (typeof group.displayName !== "string" || !group.displayName.trim()) {
            return "Group must contain displayName";
        }
        // Padloc reserves this route for creating a group.
        if (group.displayName === "new") return "This group name is not available.";

        return null;
    }

    private _validateScimGroupPatchData(patchData: ScimGroupPatch) {
        if (!Array.isArray(patchData.Operations) || patchData.Operations.length === 0) {
            return "No operations detected";
        }

        for (const operation of patchData.Operations) {
            if (
                typeof operation?.op !== "string" ||
                !["replace", "add", "remove"].includes(operation.op.toLowerCase())
            ) {
                return "Invalid group operation";
            }
            if (
                operation.op.toLowerCase() === "replace" &&
                ((operation.path && operation.path !== "displayName") ||
                    (!operation.path && !operation.value?.displayName))
            ) {
                return "Replace operations are only supported for displayName";
            }

            if (
                (operation.op.toLowerCase() === "add" || operation.op.toLowerCase() === "remove") &&
                ((operation.path && operation.path !== "members") || (!operation.path && !operation.value?.members))
            ) {
                return "Add and Remove operations are only supported for members";
            }
        }

        return null;
    }

    private _sendResponse(httpRes: ServerResponse, status: number, data: Object) {
        httpRes.statusCode = status;
        httpRes.setHeader("Content-Type", "application/json; charset=utf-8");
        httpRes.end(JSON.stringify(data, null, 2));
        return;
    }

    private async _recordActivity(id: OrgID, operation: string, error?: ScimWriteError) {
        // Concurrent requests for a Space must not overwrite one another's history.
        const time = new Date().toISOString();
        const previous = this._activityWrites.get(id) || Promise.resolve();
        const write = previous
            .then(async () => {
                const activity =
                    (await readDirectoryRecord(this.storage, DirectoryActivity, id)) || new DirectoryActivity(id);
                if (error) {
                    activity.recentErrors = [
                        { time, operation, status: error.status, detail: error.message },
                        ...activity.recentErrors,
                    ].slice(0, 5);
                } else {
                    activity.lastUpdate = time;
                }
                await this.storage.save(activity);
            })
            .catch(() => {
                // A diagnostics failure must not make a provider retry a committed change.
                console.warn("Could not save directory sync activity.");
            });
        this._activityWrites.set(id, write);
        await write;
        if (this._activityWrites.get(id) === write) this._activityWrites.delete(id);
    }

    private async _readWriteBody(request: IncomingMessage) {
        try {
            return await readJsonObject(request);
        } catch {
            throw new ScimWriteError(400, "Failed to read request body.");
        }
    }

    private _sendErrorResponse(httpRes: ServerResponse, status: number, detail: string) {
        const scimError: ScimError = {
            schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"],
            status,
            detail,
        };
        httpRes.statusCode = status;
        httpRes.setHeader("Content-Type", "application/json; charset=utf-8");
        httpRes.end(JSON.stringify(scimError, null, 2));
    }

    private _getDataFromScimRequest(httpReq: IncomingMessage) {
        const url = new URL(`http://localhost${httpReq.url || ""}`);
        const basePath = new URL(this.config.url).pathname.replace(/\/$/, "");
        const secretToken =
            url.searchParams.get("token") || httpReq.headers.authorization?.replace("Bearer ", "") || "";
        const filter = url.searchParams.get("filter") || "";

        const matchUrl = url.pathname.match(
            new RegExp(`${basePath}/(?<orgId>[^/]+)(?:/(?<resourceType>Users|Groups)(?:/(?<objectId>[^/?#]+))?)?`, "i")
        );

        const type = matchUrl?.groups?.resourceType?.toLowerCase();
        const resourceType = (type === "users" ? "User" : type === "groups" ? "Group" : undefined) as
            | "Group"
            | "User"
            | undefined;
        const orgId = matchUrl?.groups?.orgId;
        const objectId = matchUrl?.groups?.objectId;

        return {
            resourceType,
            secretToken,
            orgId,
            objectId,
            filter,
        };
    }

    private async _handleScimUsersPost({ scimOrg, config, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const newUser = body as ScimUser;
        const validationError = this._validateScimUser(newUser);
        if (validationError) throw new ScimWriteError(400, validationError);

        const email = scimEmail(newUser);

        if (scimOrg.users.some((user) => scimEmail(user) === email)) {
            throw new ScimWriteError(409, "A user with this email already exists.");
        }

        // Force just the standard core schema
        newUser.schemas = ["urn:ietf:params:scim:schemas:core:2.0:User"];
        newUser.id = await uuid();
        newUser.meta = {
            resourceType: "User",
            created: new Date().toISOString(),
            lastModified: new Date().toISOString(),
            location: this._getUserRef(config, newUser),
        };
        scimOrg.users.push(newUser);

        for (const handler of this._subscribers) {
            await handler.userCreated(this._toDirectoryUser(newUser), orgId);
        }

        return newUser;
    }

    private async _handleScimUsersPatch({ scimOrg, objectId, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const patchData = body as ScimUserPatch;
        const validationError = this._validateScimUserPatchData(patchData);
        if (validationError) throw new ScimWriteError(400, validationError);

        const userToUpdate = scimOrg.users.find((user) => user.id === objectId);

        if (!userToUpdate) {
            throw new ScimWriteError(404, "A user with this id does not exist.");
        }

        const previousEmail = scimEmail(userToUpdate);
        for (const operation of patchData.Operations) {
            if (operation.path) {
                setPath(userToUpdate, operation.path, operation.value);
            } else {
                for (const path of Object.keys(operation.value)) {
                    setPath(userToUpdate, (path as ScimUserPatchOperation["path"])!, operation.value[path]);
                }
            }
        }

        if (userToUpdate.name?.formatted !== undefined && typeof userToUpdate.name.formatted !== "string") {
            throw new ScimWriteError(400, "Invalid formatted name.");
        }
        if (previousEmail && scimEmail(userToUpdate) !== previousEmail) {
            throw new ScimWriteError(400, "Changing the email of an existing directory user is not supported.");
        }
        for (const handler of this._subscribers) {
            await handler.userUpdated(this._toDirectoryUser(userToUpdate), orgId);
        }

        userToUpdate.meta.lastModified = new Date().toISOString();

        return userToUpdate;
    }

    private async _handleScimUsersDelete({ scimOrg, objectId }: ScimWrite) {
        const orgId = scimOrg.id;

        const existingUser = scimOrg.users.find((user) => user.id === objectId);
        if (!existingUser) {
            throw new ScimWriteError(404, "A user with this id does not exist!");
        }

        for (const handler of this._subscribers) {
            await handler.userDeleted(this._toDirectoryUser(existingUser), orgId);
        }

        const existingUserIndex = scimOrg.users.findIndex((user) => user.id === objectId);
        scimOrg.users.splice(existingUserIndex, 1);
        for (const group of scimOrg.groups) {
            group.members = group.members.filter((member) => member.value !== objectId);
        }
    }

    private async _handleScimGroupsPost({ scimOrg, config, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const newGroup = body as ScimGroup;
        const validationError = this._validateScimGroup(newGroup);
        if (validationError) throw new ScimWriteError(400, validationError);

        if (scimOrg.groups.some((group) => group.displayName === newGroup.displayName)) {
            throw new ScimWriteError(409, "Groups must have unique display names.");
        }

        // Force just the standard core schema
        newGroup.schemas = ["urn:ietf:params:scim:schemas:core:2.0:Group"];
        newGroup.id = await uuid();
        newGroup.meta = {
            resourceType: "Group",
            created: new Date().toISOString(),
            lastModified: new Date().toISOString(),
            location: this._getGroupRef(config, newGroup),
        };
        const members = newGroup.members || [];
        if (!Array.isArray(members) || members.some((member) => typeof member?.value !== "string")) {
            throw new ScimWriteError(400, "Invalid group members.");
        }
        newGroup.members = [];
        this._updateGroupAtPath(config, scimOrg, newGroup, "add", "members", members);
        scimOrg.groups.push(newGroup);

        for (const handler of this._subscribers) {
            await handler.groupCreated(this._toDirectoryGroup(scimOrg, newGroup), orgId);
        }

        return newGroup;
    }

    private async _handleScimGroupsPatch({ scimOrg, config, objectId, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const patchData = body as ScimGroupPatch;
        const validationError = this._validateScimGroupPatchData(patchData);
        if (validationError) throw new ScimWriteError(400, validationError);

        const existingGroup = scimOrg.groups.find((group) => group.id === objectId);

        if (!existingGroup) {
            throw new ScimWriteError(404, "A group with this id does not exist!");
        }

        const previousName = existingGroup.displayName;

        for (const operation of patchData.Operations) {
            if (operation.path) {
                this._updateGroupAtPath(config, scimOrg, existingGroup, operation.op, operation.path, operation.value);
            } else {
                for (const path of Object.keys(operation.value)) {
                    this._updateGroupAtPath(
                        config,
                        scimOrg,
                        existingGroup,
                        operation.op,
                        path as ScimGroupPatchOperation["path"],
                        operation.value[path]
                    );
                }
            }
        }

        const invalid = this._validateScimGroup(existingGroup);
        if (invalid) throw new ScimWriteError(400, invalid);
        if (scimOrg.groups.some((g) => g.id !== objectId && g.displayName === existingGroup.displayName)) {
            throw new ScimWriteError(409, "Groups must have unique display names.");
        }
        existingGroup.meta.lastModified = new Date().toISOString();

        for (const handler of this._subscribers) {
            await handler.groupUpdated(
                this._toDirectoryGroup(scimOrg, existingGroup),
                orgId,
                previousName !== existingGroup.displayName ? previousName : undefined
            );
        }

        return existingGroup;
    }

    private async _handleScimGroupsDelete({ scimOrg, objectId }: ScimWrite) {
        const orgId = scimOrg.id;

        const existingGroup = scimOrg.groups.find((group) => group.id === objectId);

        if (!existingGroup) {
            throw new ScimWriteError(404, "A group with this id does not exist.");
        }

        for (const handler of this._subscribers) {
            await handler.groupDeleted(this._toDirectoryGroup(scimOrg, existingGroup), orgId);
        }

        const existingGroupIndex = scimOrg.groups.findIndex((group) => group.id === objectId);
        scimOrg.groups.splice(existingGroupIndex, 1);
    }

    private async _handleScimGet(httpReq: IncomingMessage, httpRes: ServerResponse) {
        const { resourceType, secretToken, orgId, objectId, filter } = this._getDataFromScimRequest(httpReq);
        const [queryField, queryOperator, ...queryParts] = filter?.split(" ") || [];
        const queryValue = queryParts.join(" ");

        if (!secretToken || !orgId) {
            return this._sendErrorResponse(httpRes, 400, "Empty SCIM Secret Token / Space ID");
        }

        if (!(await this._authorize(orgId, secretToken, httpRes))) return;
        const scimOrg = await this._getScimOrg(orgId);
        const listResponse: ScimListResponse = {
            id: await uuid(),
            schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
            totalResults: 0,
            Resources: [],
            startIndex: 1,
            itemsPerPage: 20,
        };

        if (!resourceType || resourceType === "Group") {
            const groups = scimOrg.groups.filter((group) => {
                if (objectId) {
                    return group.id === objectId;
                }

                if (queryField === "displayName" && queryOperator === "eq") {
                    return group.displayName === queryValue.replace(/"/g, "");
                }

                return true;
            });
            listResponse.Resources.push(...groups);
        }

        if (!resourceType || resourceType === "User") {
            const users = scimOrg.users.filter((user) => {
                if (objectId) {
                    return user.id === objectId;
                }

                if (queryField === "userName" && queryOperator === "eq") {
                    return user.userName === queryValue.replace(/"/g, "");
                }

                return true;
            });
            listResponse.Resources.push(...users);
        }

        // TODO: Add proper pagination
        listResponse.totalResults = listResponse.itemsPerPage = listResponse.Resources.length;

        return this._sendResponse(httpRes, 200, listResponse);
    }

    // Keep the existing group-first matching order and the combined GET listing.
    private readonly _routes = [
        { method: "GET", resource: "Groups", handle: this._handleScimGet },
        { method: "GET", resource: "Users", handle: this._handleScimGet },
        { method: "GET", resource: "", handle: this._handleScimGet },
        { method: "POST", resource: "Groups", handle: this._handleScimGroupsPost },
        { method: "POST", resource: "Users", handle: this._handleScimUsersPost },
        { method: "PATCH", resource: "Groups", handle: this._handleScimGroupsPatch },
        { method: "PATCH", resource: "Users", handle: this._handleScimUsersPatch },
        { method: "DELETE", resource: "Groups", handle: this._handleScimGroupsDelete },
        { method: "DELETE", resource: "Users", handle: this._handleScimUsersDelete },
    ] as const;

    private async _handleScimRequest(httpReq: IncomingMessage, httpRes: ServerResponse) {
        const routes = this._routes.filter(({ method }) => method === httpReq.method);
        if (!routes.length) {
            httpRes.statusCode = 405;
            httpRes.end();
            return;
        }

        const { pathname } = new URL(`http://localhost${httpReq.url || ""}`);
        const route = routes.find(({ resource }) => !resource || pathname.includes("/" + resource));
        if (!route) {
            httpRes.statusCode = 404;
            httpRes.end();
            return;
        }
        if (route.method === "GET") return route.handle.call(this, httpReq, httpRes);

        const { orgId, secretToken, objectId } = this._getDataFromScimRequest(httpReq);
        if (!orgId || !secretToken) {
            return this._sendErrorResponse(httpRes, 400, "Empty SCIM Secret Token / Space ID");
        }
        const config = await this._authorize(orgId, secretToken, httpRes);
        if (!config) return;

        const operation = route.method + " /" + route.resource;
        let result: ScimUser | ScimGroup | void;
        try {
            if (route.method !== "POST" && !objectId) throw new ScimWriteError(400, "Missing resource ID.");
            const body = route.method === "DELETE" ? undefined : await this._readWriteBody(httpReq);
            const scimOrg = await this._getScimOrg(orgId);
            const handle: (write: ScimWrite) => Promise<ScimUser | ScimGroup | void> = route.handle;
            result = await handle.call(this, { config, scimOrg, objectId, body });
            await this.storage.save(scimOrg);
        } catch (error) {
            const failure =
                error instanceof ScimWriteError
                    ? error
                    : error instanceof DirectoryConflict
                    ? new ScimWriteError(409, "Directory change conflicts with an existing Space entry.")
                    : new ScimWriteError(500, "Unexpected Error");
            await this._recordActivity(orgId, operation, failure);
            return this._sendErrorResponse(httpRes, failure.status, failure.message);
        }

        await this._recordActivity(orgId, operation);
        if (result) return this._sendResponse(httpRes, route.method === "POST" ? 201 : 200, result);
        httpRes.statusCode = 204;
        httpRes.end();
    }

    private _createServer() {
        return createRequestServer(
            (req, res) => this._handleScimRequest(req, res),
            (res) => this._sendErrorResponse(res, 500, "Internal server error")
        );
    }

    private async _startScimServer() {
        console.log(`Starting SCIM server on port ${this.config.port}`);
        const server = this._createServer();
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(this.config.port, () => {
                server.off("error", reject);
                resolve();
            });
        });
    }

    private _getUserRef(config: DirectoryConfig, user: ScimUser) {
        return `${config.url}/Users/${user.id}`;
    }

    private _getGroupRef(config: DirectoryConfig, group: ScimGroup) {
        return `${config.url}/Groups/${group.id}`;
    }

    private _updateGroupAtPath(
        config: DirectoryConfig,
        scimOrg: ScimOrg,
        group: ScimGroup,
        operation: ScimGroupPatchOperation["op"],
        scimPath: ScimGroupPatchOperation["path"],
        value: any
    ) {
        switch (scimPath) {
            case "displayName":
                group.displayName = value;
                break;
            case "members":
                for (const { value: memberId } of value) {
                    if (!group.members) {
                        group.members = [];
                    }

                    if (operation.toLowerCase() === "add") {
                        const user = scimOrg.users.find((user) => user.id === memberId);
                        if (user && !group.members.some((member) => member.value === memberId)) {
                            group.members.push({
                                value: memberId,
                                display: user.displayName,
                                $ref: this._getUserRef(config, user),
                            });
                        }
                    } else if (operation.toLowerCase() === "remove") {
                        group.members = group.members.filter((member) => member.value !== memberId);
                    }
                }
                break;
            default:
            // Ignore all other paths, we don't care about them
        }
    }
}
