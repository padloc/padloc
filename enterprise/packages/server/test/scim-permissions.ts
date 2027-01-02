import { strict as assert } from "assert";
import { Server } from "http";
import { AddressInfo } from "net";
import { afterEach, beforeEach, suite, test } from "mocha";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { Org } from "@padloc/core/src/org";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { ScimConfig, ScimDirectory } from "../src/directory/scim/data";
import { MemoryStorage } from "@padloc/core/src/storage";
import { NodePlatform } from "@padloc/server/src/platform/node";
import { ScimServer, ScimServerConfig } from "../src/directory/scim/server";

suite("SCIM permission matrix", () => {
    const target = new Uint8Array(32).fill(1);
    const other = new Uint8Array(32).fill(2);
    const invalid = new Uint8Array(32).fill(3);
    const credentials = [
        { name: "missing token", token: undefined, query: false, denied: 400 },
        { name: "invalid bearer", token: invalid, query: false, denied: 401 },
        { name: "other organization's bearer", token: other, query: false, denied: 401 },
        { name: "other organization's query token", token: other, query: true, denied: 401 },
        { name: "matching bearer", token: target, query: false, denied: 0 },
        { name: "matching query token", token: target, query: true, denied: 0 },
    ];
    let previous: ReturnType<typeof getPlatform>;
    let storage: MemoryStorage;
    let server: Server;
    let scim: ScimServer;
    let events: string[];

    beforeEach(async () => {
        previous = getPlatform();
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        for (const [orgId, secret] of [
            ["target", target],
            ["other", other],
        ] as const) {
            const org = new Org();
            org.id = orgId;
            await storage.save(Object.assign(new ScimConfig(org.id), { secret }));
            await storage.save(org);
            // Both tenants deliberately use the same local resource IDs.
            const users = [{ id: "user", userName: orgId + "@example.test", active: true, meta: {} }];
            const groups = [{ id: "group", displayName: orgId, members: [], meta: {} }];
            await storage.save(new ScimDirectory(orgId, users, groups));
        }
        scim = new ScimServer(new ScimServerConfig(), storage);
        events = [];
        const record = (event: string) => async (_entry: unknown, orgId: string) => {
            events.push(orgId + ":" + event);
        };
        scim.subscribe({
            userCreated: record("POST Users"),
            userUpdated: record("UPDATE Users"),
            userDeleted: record("DELETE Users"),
            groupCreated: record("POST Groups"),
            groupUpdated: record("UPDATE Groups"),
            groupDeleted: record("DELETE Groups"),
        });
        server = scim["_createServer"]();
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
    });

    afterEach(async () => {
        setPlatform(previous);
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    });

    async function snapshot(id: string) {
        return JSON.stringify([
            (await storage.get(Org, id)).toRaw(),
            (await storage.get(ScimConfig, id)).toRaw(),
            (await storage.get(ScimDirectory, id)).toRaw(),
        ]);
    }

    test("a credential change applies to the next HTTP request", async () => {
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/target/Users`;
        const read = async (secret: Uint8Array) => {
            const response = await fetch(url, { headers: { Authorization: "Bearer " + bytesToBase64(secret) } });
            await response.text();
            return response.status;
        };
        assert.equal(await read(target), 200);
        const replacement = new Uint8Array(32).fill(4);
        const config = await storage.get(ScimConfig, "target");
        config.secret = replacement;
        await storage.save(config);
        assert.equal(await read(target), 401);
        assert.equal(await read(replacement), 200);
    });

    test("unsupported routes and methods do not trigger directory changes", async () => {
        const before = await snapshot("target");
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/target/`;
        for (const [method, path, status] of [
            ["POST", "Unknown", 404],
            ["PUT", "Users", 400],
            ["PUT", "Groups/group", 404],
            ["OPTIONS", "Users", 405],
        ] as const) {
            const response = await fetch(base + path, {
                method,
                headers: { Authorization: "Bearer " + bytesToBase64(target) },
            });
            assert.equal(response.status, status);
            await response.text();
        }
        assert.deepEqual(events, []);
        assert.equal(await snapshot("target"), before);
    });

    // Every registered route must run the full organization-token policy matrix below.
    const covered = new Set<string>();
    test("every SCIM route has an organization-token policy test", () => {
        const routes = scim["_routes"].map(({ method, resource }) => method + " /" + resource);
        assert.deepEqual(routes.sort(), [...covered].sort());
    });

    for (const resource of ["Users", "Groups", ""] as const) {
        const users = resource === "Users";
        const id = users ? "user" : "group";
        const collection = users ? "users" : "groups";
        const create = users
            ? { userName: "new@example.test", name: { formatted: "New" }, active: true }
            : { displayName: "New" };
        const change = users ? { path: "active", value: false } : { path: "displayName", value: "Changed" };
        const patch = { Operations: [{ op: "replace", ...change }] };
        for (const [method, suffix, body, status] of [
            ["GET", "", undefined, 200],
            ["GET", "/" + id, undefined, 200],
            ["POST", "", create, 201],
            ["PUT", "/" + id, { userName: "target@example.test", active: false }, 200],
            ["PATCH", "/" + id, patch, 200],
            ["DELETE", "/" + id, undefined, 204],
        ] as const) {
            if (!resource && (method !== "GET" || suffix)) continue;
            if (method === "PUT" && !users) continue;
            covered.add(method + " /" + resource);
            suite(method + " /" + resource + suffix, () => {
                for (const { name, token, query, denied } of credentials) {
                    test(name, async () => {
                        const before = await snapshot("target");
                        const unrelated = await snapshot("other");
                        const url = new URL(
                            `http://127.0.0.1:${(server.address() as AddressInfo).port}/target/${resource}${suffix}`
                        );
                        const headers: Record<string, string> = { "Content-Type": "application/scim+json" };
                        if (token) {
                            if (query) url.searchParams.set("token", bytesToBase64(token));
                            else headers.Authorization = "Bearer " + bytesToBase64(token);
                        }
                        const response = await fetch(url, { method, headers, body: JSON.stringify(body) });
                        const text = await response.text();
                        assert.equal(response.status, denied || status);
                        assert.equal(await snapshot("other"), unrelated);
                        if (denied || method === "GET") {
                            assert.deepEqual(events, []);
                            assert.equal(await snapshot("target"), before);
                            const result = JSON.parse(text);
                            if (denied) {
                                assert.deepEqual(result.schemas, ["urn:ietf:params:scim:api:messages:2.0:Error"]);
                                assert.equal(result.status, denied);
                                assert.equal(result.Resources, undefined);
                            } else {
                                const stored = await storage.get(ScimDirectory<any, any>, "target");
                                const { groups, users } = stored;
                                assert.deepEqual(
                                    suffix ? result : result.Resources,
                                    suffix
                                        ? stored[collection][0]
                                        : resource
                                        ? stored[collection]
                                        : [...groups, ...users]
                                );
                            }
                            return;
                        }
                        const update = method === "PATCH" || method === "PUT";
                        assert.deepEqual(events, [`target:${update ? "UPDATE" : method} ${resource}`]);
                        const records = (await storage.get(ScimDirectory<any, any>, "target"))[collection];
                        if (method === "POST") {
                            assert.equal(records.length, 2);
                            assert.equal(records[1].id, JSON.parse(text).id);
                            assert.equal(
                                users ? records[1].userName : records[1].displayName,
                                users ? "new@example.test" : "New"
                            );
                        } else if (update) {
                            assert.equal(records[0][change.path], change.value);
                        } else {
                            assert.deepEqual(records, []);
                        }
                    });
                }
            });
        }
    }
});
