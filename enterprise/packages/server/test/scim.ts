import { suite, test, beforeEach, afterEach } from "mocha";
import { assert } from "chai";
import { request, Server } from "http";
import { AddressInfo } from "net";
import { Org } from "@padloc/core/src/org";
import { DirectoryActivity } from "../src/directory/store";
import { ScimConfig, ScimDirectory } from "../src/directory/scim/data";
import { MemoryStorage } from "@padloc/core/src/storage";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { NodePlatform } from "@padloc/server/src/platform/node";
import { ScimServer, ScimServerConfig } from "../src/directory/scim/server";

suite("SCIM GET authentication", () => {
    let server: Server;
    let scim: ScimServer;
    let storage: MemoryStorage;
    let org: Org;
    let previousPlatform: ReturnType<typeof getPlatform>;
    const secret = new Uint8Array(32).fill(42);
    const user = { id: "user-1", userName: "alice%+test@example.com", externalId: "external-user-1" };
    const group = { id: "group-1", displayName: "Engineering", members: [{ value: user.id }] };

    beforeEach(async () => {
        previousPlatform = getPlatform();
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        org = new Org();
        org.id = "scim-test-org";
        await storage.save(Object.assign(new ScimConfig(org.id), { secret }));
        await storage.save(org);
        await storage.save(new ScimDirectory(org.id, [user], [group]));
        scim = new ScimServer(new ScimServerConfig(), storage);
        // Exercise the production request dispatcher over HTTP without starting a persistent listener.
        server = scim["_createServer"]();
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    });

    afterEach(async () => {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        setPlatform(previousPlatform);
    });

    async function get(path: string, token?: string, queryToken = false) {
        return new Promise<{ status: number; body: any }>((resolve, reject) => {
            const req = request(
                {
                    host: "127.0.0.1",
                    port: (server.address() as AddressInfo).port,
                    path: `/${org.id}${path}${queryToken ? `?token=${encodeURIComponent(token!)}` : ""}`,
                    headers: token && !queryToken ? { Authorization: `Bearer ${token}` } : {},
                },
                (res) => {
                    let body = "";
                    res.on("data", (chunk) => (body += chunk));
                    res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(body) }));
                }
            );
            req.on("error", reject);
            req.end();
        });
    }

    for (const [resource, record] of [
        ["Users", user],
        ["Groups", group],
    ] as const) {
        for (const suffix of ["", `/${record.id}`]) {
            const path = `/${resource}${suffix}`;
            test(`rejects invalid tokens for ${path}`, async () => {
                for (const token of [bytesToBase64(new Uint8Array(32).fill(7)), "AAAA", "malformed"]) {
                    const response = await get(path, token);
                    assert.equal(response.status, 401);
                    assert.equal(response.body.detail, "Invalid SCIM Secret Token");
                    assert.notProperty(response.body, "Resources");
                }
            });
            test(`allows the configured token for ${path}`, async () => {
                const response = await get(path, bytesToBase64(secret));
                assert.equal(response.status, 200);
                if (suffix) assert.deepEqual(response.body, record);
                else assert.deepEqual(response.body.Resources, [record]);
            });
        }
        test(`rejects a missing token for ${resource}`, async () => {
            assert.equal((await get(`/${resource}`)).status, 400);
        });
        test(`validates query tokens for ${resource}`, async () => {
            assert.equal((await get(`/${resource}`, "AAAA", true)).status, 401);
            assert.equal((await get(`/${resource}`, bytesToBase64(secret), true)).status, 200);
        });
    }

    test("decodes filters once and keeps serving authenticated requests", async () => {
        assert.equal((await get("/Users?filter=%25")).status, 400);
        const token = bytesToBase64(secret);
        const filter = encodeURIComponent('userName eq "alice%+test@example.com"');
        assert.equal((await get("/Users?filter=" + filter, token)).body.totalResults, 1);
        assert.equal((await get("/Users", token)).status, 200);
    });

    test("unauthenticated malformed writes cannot add sync errors", async () => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${org.id}/Groups`, {
            method: "POST",
            headers: { Authorization: "Bearer invalid" },
            body: "null",
        });
        assert.equal(response.status, 401);
        await response.text();
        assert.isEmpty(await storage.list(DirectoryActivity));
    });

    test("rejects malformed user and group bodies without disrupting subsequent reads", async () => {
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${org.id}`;
        for (const [method, path, body] of [
            ["POST", "Users", null],
            ["POST", "Groups", null],
            ["POST", "Users", { emails: [null] }],
            ["POST", "Users", { userName: 42 }],
            ["PATCH", "Users/user-1", []],
            ["PATCH", "Groups/group-1", null],
            ["PATCH", "Groups/group-1", { Operations: [null] }],
            ["PATCH", "Groups/group-1", { Operations: [{ op: "replace" }] }],
        ] as const) {
            const response = await fetch(`${base}/${path}`, {
                method,
                headers: { Authorization: `Bearer ${bytesToBase64(secret)}` },
                body: JSON.stringify(body),
            });
            assert.equal(response.status, 400);
            await response.text();
        }
        assert.equal((await get("/Groups", bytesToBase64(secret))).status, 200);
    });

    test("contains unexpected failures and returns a generic SCIM error", async () => {
        const lookup = scim["_getScimOrg"];
        scim["_getScimOrg"] = async () => {
            throw new Error("private details");
        };
        const token = bytesToBase64(secret);
        const response = await get("/Users", token);
        assert.equal(response.status, 500);
        assert.equal(response.body.detail, "Internal server error");
        const write = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${org.id}/Users/user-1`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(write.status, 500);
        assert.notInclude(await write.text(), "private details");
        const activity = await storage.get(DirectoryActivity, org.id);
        assert.equal(activity.recentErrors.length, 1);
        assert.equal(activity.recentErrors[0].status, 500);
        assert.notInclude(activity.toJSON(), "private details");
        scim["_getScimOrg"] = lookup;
        assert.equal((await get("/Users", token)).status, 200);
    });

    test("rejects reads when SCIM is not configured", async () => {
        await storage.delete(new ScimConfig(org.id));
        assert.equal((await get("/Users", bytesToBase64(secret))).status, 400);
    });

    test("rejects orphaned directory data without an organization", async () => {
        await storage.delete(org);
        assert.equal((await get("/Users", bytesToBase64(secret))).status, 404);
    });
});
