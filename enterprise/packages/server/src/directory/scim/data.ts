import { AsBytes } from "@padloc/core/src/encoding";
import { OrgID } from "@padloc/core/src/org";
import { DirectoryConnection, DirectoryData } from "../store";

export class ScimConfig extends DirectoryConnection {
    provider = "scim";
    url = "";

    @AsBytes()
    secret!: Uint8Array;
}

export class ScimDirectory<User = unknown, Group = unknown> extends DirectoryData {
    constructor(id: OrgID = "", public users: User[] = [], public groups: Group[] = []) {
        super(id);
    }
}

export interface ScimUserIdentity {
    userName?: string;
    name?: { formatted?: string; givenName?: string; familyName?: string };
    displayName?: string;
    emails?: { value: string; primary?: boolean; type?: string }[];
}

// Derive the member name without storing a synthetic formatted value that
// would take precedence over later changes to the provider's attributes.
export function scimName({ name, displayName }: ScimUserIdentity) {
    return (
        name?.formatted?.trim() ||
        displayName?.trim() ||
        [name?.givenName?.trim(), name?.familyName?.trim()].filter(Boolean).join(" ") ||
        undefined
    );
}

export function scimEmail(user: ScimUserIdentity) {
    const emails = user.emails;
    if (!Array.isArray(emails) || !emails.length) {
        return typeof user.userName === "string" && user.userName.includes("@") ? user.userName : "";
    }
    return emails.find((e) => e.primary)?.value || emails.find((e) => e.type === "work")?.value || emails[0].value;
}

// Never retain arbitrary extensions, write-only attributes or nested objects.
type Resource = Record<string, unknown>;

function strings(value: unknown, keys: string[]): Resource {
    const source = value as Resource;
    return Object.fromEntries(keys.filter((key) => typeof source?.[key] === "string").map((key) => [key, source[key]]));
}

function resource(input: Resource, type: "User" | "Group") {
    const result = strings(input, ["id", "displayName", "externalId"]);
    if (Array.isArray(input.schemas)) result.schemas = ["urn:ietf:params:scim:schemas:core:2.0:" + type];
    if (input.meta)
        result.meta = strings(input.meta, ["resourceType", "created", "lastModified", "location", "version"]);
    return result;
}

export function projectUser<T>(user: T): T {
    const input = user as Resource;
    const result = resource(input, "User");
    if (typeof input.userName === "string") result.userName = input.userName;
    if (typeof input.active === "boolean") result.active = input.active;
    if (input.name) result.name = strings(input.name, ["formatted", "givenName", "familyName"]);
    if (Array.isArray(input.emails))
        result.emails = input.emails
            .filter((item) => typeof item?.value === "string")
            .map((item) => {
                const email = strings(item, ["type", "value"]);
                if (typeof item.primary === "boolean") email.primary = item.primary;
                return email;
            });
    return result as T;
}

export function projectGroup<T>(group: T): T {
    const input = group as Resource;
    const result = resource(input, "Group");
    if (Array.isArray(input.members))
        result.members = input.members
            .filter((item) => typeof item?.value === "string")
            .map((item) => strings(item, ["value", "display", "$ref"]));
    return result as T;
}
