import { isDeepStrictEqual } from "node:util";
import { Storage } from "@padloc/core/src/storage";
import { Config, ConfigParam } from "@padloc/core/src/config";
import { Org, OrgID } from "@padloc/core/src/org";
import { DirectoryProvider, DirectorySubscriber, DirectoryUser, DirectoryGroup } from "@padloc/core/src/directory";
import { IncomingMessage, ServerResponse } from "http";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { base64ToBytes } from "@padloc/core/src/encoding";
import { setPath, uuid } from "@padloc/core/src/util";
import { createRequestServer, readJsonObject } from "@padloc/server/src/transport/http";
import { projectUser, projectGroup } from "@padloc/server/src/scim-data";
import { recordActivity, writeDirectory } from "./directory-writer";
import { DirectoryConflict } from "./directory";
import {
    DirectoryConfig,
    ScimDirectory,
    readDirectoryRecord,
    directoryEmailKey,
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
    unchanged?: boolean;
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

    constructor(public readonly config: ScimServerConfig, public readonly storage: Storage) {}

    subscribe(sub: DirectorySubscriber) {
        this._subscribers.push(sub);
    }

    async init() {
        await this._startScimServer();
    }

    private async _getScimOrg(id: OrgID): Promise<ScimOrg> {
        const roster = await readDirectoryRecord(this.storage, ScimDirectory<ScimUser, ScimGroup>, id);
        return roster ?? new ScimDirectory(id);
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
            active: user.active ?? true,
            externalId: user.externalId,
        };
    }

    private _toDirectoryGroup(org: ScimOrg, group: ScimGroup): DirectoryGroup {
        const users = new Map(org.users.map((user) => [user.id, user]));
        const members = [];
        for (const { value } of group.members || []) {
            const user = users.get(value);
            if (!user) throw new ScimWriteError(400, "Unknown group member.");
            members.push(this._toDirectoryUser(user));
        }
        return {
            id: group.id,
            name: group.displayName,
            members,
        };
    }

    private _validateScimUser(user: ScimUser, partial = false) {
        if (user.active !== undefined && typeof user.active !== "boolean") return "Invalid active flag.";
        if (
            [
                user.userName,
                user.externalId,
                user.displayName,
                user.name?.formatted,
                user.name?.givenName,
                user.name?.familyName,
            ].some((value) => value !== undefined && typeof value !== "string")
        )
            return "Invalid user attribute.";
        if (user.name !== undefined && (!user.name || typeof user.name !== "object" || Array.isArray(user.name)))
            return "Invalid name.";
        if (
            user.emails !== undefined &&
            (!Array.isArray(user.emails) ||
                user.emails.some(
                    (email) =>
                        typeof email?.value !== "string" ||
                        !email.value.trim() ||
                        (email.primary !== undefined && typeof email.primary !== "boolean") ||
                        (email.type !== undefined && typeof email.type !== "string")
                ))
        ) {
            return "Invalid user emails";
        }
        if (partial) return null;
        if (!scimEmail(user)?.trim()) {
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
                if (operation.value === undefined || !supportedPaths.has(operation.path)) {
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
        if (group.externalId !== undefined && typeof group.externalId !== "string") return "Invalid external ID.";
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
                operation.path === undefined &&
                (!operation.value ||
                    typeof operation.value !== "object" ||
                    Array.isArray(operation.value) ||
                    !Object.keys(operation.value).length)
            )
                return "Invalid group operation";
            if (operation.path !== undefined && (typeof operation.path !== "string" || !operation.path))
                return "Invalid group path";
        }

        return null;
    }

    private _sendResponse(httpRes: ServerResponse, status: number, data: Object) {
        httpRes.statusCode = status;
        httpRes.setHeader("Content-Type", "application/json; charset=utf-8");
        httpRes.end(JSON.stringify(data, null, 2));
        return;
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

        const matchUrl = url.pathname.startsWith(basePath + "/")
            ? url.pathname
                  .slice(basePath.length)
                  .match(/^\/(?<orgId>[^/]+)(?:\/(?<resourceType>Users|Groups)(?:\/(?<objectId>[^/]+))?)?\/?$/i)
            : null;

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
            params: url.searchParams,
        };
    }

    private async _handleScimUsersPost({ scimOrg, config, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const validationError = this._validateScimUser(body as ScimUser);
        if (validationError) throw new ScimWriteError(400, validationError);
        const newUser = projectUser(body as ScimUser);
        newUser.active ??= true;

        const email = scimEmail(newUser);

        if (scimOrg.users.some((user) => directoryEmailKey(scimEmail(user)) === directoryEmailKey(email))) {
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

    private async _handleScimUsersPatch(write: ScimWrite) {
        const { scimOrg, objectId, body } = write;
        const orgId = scimOrg.id;
        const patchData = body as ScimUserPatch;
        const validationError = this._validateScimUserPatchData(patchData);
        if (validationError) throw new ScimWriteError(400, validationError);

        let userToUpdate = scimOrg.users.find((user) => user.id === objectId);

        if (!userToUpdate) {
            throw new ScimWriteError(404, "A user with this id does not exist.");
        }

        const original = projectUser(userToUpdate);
        const previousEmail = scimEmail(userToUpdate);
        const index = scimOrg.users.indexOf(userToUpdate);
        for (const operation of patchData.Operations) {
            if (operation.path) {
                setPath(userToUpdate, operation.path, operation.value);
            } else {
                for (const path of Object.keys(operation.value)) {
                    setPath(userToUpdate, (path as ScimUserPatchOperation["path"])!, operation.value[path]);
                }
            }
        }

        const invalid = this._validateScimUser(userToUpdate, true);
        if (invalid) throw new ScimWriteError(400, invalid);
        userToUpdate = scimOrg.users[index] = projectUser(userToUpdate);
        if (previousEmail && directoryEmailKey(scimEmail(userToUpdate)) !== directoryEmailKey(previousEmail)) {
            throw new ScimWriteError(400, "Changing the email of an existing directory user is not supported.");
        }
        if (isDeepStrictEqual(original, userToUpdate)) {
            write.unchanged = true;
            return userToUpdate;
        }
        for (const handler of this._subscribers) {
            await handler.userUpdated(this._toDirectoryUser(userToUpdate), orgId);
        }

        userToUpdate.meta = { ...userToUpdate.meta, lastModified: new Date().toISOString() };

        return userToUpdate;
    }

    private async _handleScimUsersDelete({ scimOrg, config, objectId }: ScimWrite) {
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
            const previous = group.members || [];
            group.members = previous.filter((member) => member.value !== objectId);
            // Without member sync the local member survives, but the
            // provider's managed group no longer contains that member.
            if (config.syncGroups && !config.syncMembers && group.members.length !== previous.length) {
                for (const handler of this._subscribers)
                    await handler.groupUpdated(this._toDirectoryGroup(scimOrg, group), orgId);
            }
        }
    }

    private async _handleScimGroupsPost({ scimOrg, config, body }: ScimWrite) {
        const orgId = scimOrg.id;
        const newGroup = projectGroup(body as ScimGroup);
        const validationError = this._validateScimGroup(body as ScimGroup);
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
        const members = (body as ScimGroup).members === undefined ? [] : (body as ScimGroup).members;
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

    private async _handleScimGroupsPatch(write: ScimWrite) {
        const { scimOrg, config, objectId, body } = write;
        const orgId = scimOrg.id;
        const patchData = body as ScimGroupPatch;
        const validationError = this._validateScimGroupPatchData(patchData);
        if (validationError) throw new ScimWriteError(400, validationError);

        const existingGroup = scimOrg.groups.find((group) => group.id === objectId);

        if (!existingGroup) {
            throw new ScimWriteError(404, "A group with this id does not exist!");
        }

        const original = projectGroup(existingGroup);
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
        if (isDeepStrictEqual(original, projectGroup(existingGroup))) {
            write.unchanged = true;
            return original;
        }
        existingGroup.meta = { ...existingGroup.meta, lastModified: new Date().toISOString() };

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
        const { resourceType, secretToken, orgId, objectId, filter, params } = this._getDataFromScimRequest(httpReq);
        if (!secretToken || !orgId) return this._sendErrorResponse(httpRes, 400, "Empty SCIM Secret Token / Space ID");
        if (!(await this._authorize(orgId, secretToken, httpRes))) return;
        const { users, groups } = await this._getScimOrg(orgId);
        const resources: (ScimUser | ScimGroup)[] =
            resourceType === "Group" ? groups : resourceType === "User" ? users : [...groups, ...users];
        const groupSet = !resourceType ? new Set(groups) : undefined;
        const project = (item: ScimUser | ScimGroup) =>
            resourceType === "Group" || groupSet?.has(item as ScimGroup) ? projectGroup(item) : projectUser(item);
        if (objectId) {
            const record = resources.find((item) => item.id === objectId);
            if (!record) return this._sendErrorResponse(httpRes, 404, "Resource not found.");
            return this._sendResponse(httpRes, 200, project(record));
        }
        let matches = resources;
        if (filter) {
            const parts = /^\s*(userName|displayName|externalId|id)\s+eq\s+("(?:[^"\\]|\\.)*")\s*$/i.exec(filter);
            if (!parts || (resourceType === "Group" && parts[1].toLowerCase() === "username"))
                return this._sendErrorResponse(httpRes, 400, "Unsupported filter.");
            let value: string;
            try {
                value = JSON.parse(parts[2]);
            } catch {
                return this._sendErrorResponse(httpRes, 400, "Invalid filter.");
            }
            const key = parts[1].toLowerCase();
            matches = resources.filter((item) => {
                switch (key) {
                    case "username":
                        return (item as ScimUser).userName?.toLowerCase() === value.toLowerCase();
                    case "displayname":
                        return item.displayName?.toLowerCase() === value.toLowerCase();
                    case "externalid":
                        return item.externalId === value;
                    default:
                        return item.id === value;
                }
            });
        }
        const integer = (name: string, fallback: number) => {
            const input = params.get(name);
            return input === null ? fallback : /^-?\d+$/.test(input) ? Number(input) : NaN;
        };
        const startIndex = Math.max(1, integer("startIndex", 1));
        const count = Math.max(0, integer("count", matches.length));
        if (!Number.isSafeInteger(startIndex) || !Number.isSafeInteger(count))
            return this._sendErrorResponse(httpRes, 400, "Invalid pagination.");
        const page = matches.slice(startIndex - 1, startIndex - 1 + count);
        const result: ScimListResponse = {
            id: await uuid(),
            schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
            totalResults: matches.length,
            startIndex,
            itemsPerPage: page.length,
            Resources: page.map(project),
        };
        return this._sendResponse(httpRes, 200, result);
    }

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

        const { orgId, secretToken, objectId, resourceType } = this._getDataFromScimRequest(httpReq);
        const route = routes.find(({ resource }) => resource === (resourceType ? resourceType + "s" : ""));
        if (!route || !orgId || (route.method === "POST" && objectId))
            return this._sendErrorResponse(httpRes, 404, "Resource not found.");
        if (route.method === "GET") return route.handle.call(this, httpReq, httpRes);

        if (!orgId || !secretToken) {
            return this._sendErrorResponse(httpRes, 400, "Empty SCIM Secret Token / Space ID");
        }
        const config = await this._authorize(orgId, secretToken, httpRes);
        if (!config) return;

        const requestLabel = route.method + " /" + route.resource;
        const action = { POST: "create", PATCH: "update", DELETE: "delete" }[route.method];
        const operation = (route.resource === "Users" ? "user" : "group") + "." + action;
        let changed = true;
        let result: ScimUser | ScimGroup | void;
        let authorized = true;
        try {
            if (route.method !== "POST" && !objectId) throw new ScimWriteError(400, "Missing resource ID.");
            const body = route.method === "DELETE" ? undefined : await this._readWriteBody(httpReq);
            result = await writeDirectory(this.storage, async () => {
                // A rotation or revocation can occur while the body is arriving.
                const current = await this._authorize(orgId, secretToken, httpRes);
                if (!current) {
                    authorized = false;
                    return;
                }
                const scimOrg = await this._getScimOrg(orgId);
                const handle: (write: ScimWrite) => Promise<ScimUser | ScimGroup | void> = route.handle;
                const write: ScimWrite = { config: current, scimOrg, objectId, body };
                const record = await handle.call(this, write);
                changed = !write.unchanged;
                if (changed) await this.storage.save(scimOrg);
                return record;
            });
            if (!authorized) return;
        } catch (error) {
            const failure =
                error instanceof ScimWriteError
                    ? error
                    : error instanceof DirectoryConflict
                    ? new ScimWriteError(409, "Directory change conflicts with an existing Space entry.")
                    : new ScimWriteError(500, "Unexpected Error");
            await recordActivity(this.storage, orgId, operation, {
                error: { status: failure.status, detail: failure.message, operation: requestLabel },
            });
            return this._sendErrorResponse(httpRes, failure.status, failure.message);
        }

        await recordActivity(this.storage, orgId, operation, { changed });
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
        path: string | undefined,
        value: unknown
    ) {
        const op = operation.toLowerCase();
        if (path === "displayName" && op === "replace" && typeof value === "string") {
            group.displayName = value;
            return;
        }
        const filtered = path?.match(/^members\[\s*value\s+eq\s+"([^"]+)"\s*\]$/i);
        if (filtered && op === "remove") {
            group.members = (group.members || []).filter((m) => m.value !== filtered[1]);
            return;
        }
        if (path !== "members") throw new ScimWriteError(400, "Unsupported group path.");
        if (op === "remove" && value === undefined) {
            group.members = [];
            return;
        }
        if (!Array.isArray(value) || value.some((m) => typeof m?.value !== "string" || !m.value))
            throw new ScimWriteError(400, "Invalid group members.");
        const members = new Map((op === "replace" ? [] : group.members || []).map((m) => [m.value, m]));
        const users = new Map(scimOrg.users.map((user) => [user.id, user]));
        for (const { value: id } of value) {
            if (op === "remove") {
                members.delete(id);
                continue;
            }
            const user = users.get(id);
            if (!user) throw new ScimWriteError(400, "Unknown group member.");
            members.set(id, { value: id, display: user.displayName, $ref: this._getUserRef(config, user) });
        }
        group.members = [...members.values()];
    }
}
