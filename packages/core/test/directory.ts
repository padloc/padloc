import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { AuthInfo } from "../src/api";
import { AppState } from "../src/app";
import { Client } from "../src/client";
import { Org } from "../src/org";
import { OrgProvisioning, Provisioning } from "../src/provisioning";
import { Request, Response } from "../src/transport";

suite("Directory compatibility", () => {
    const legacy = {
        ...Object.assign(new Org(), { id: "org" }).toRaw(),
        directory: {
            syncProvider: "scim",
            syncMembers: true,
            syncGroups: false,
            scim: { secretToken: "legacy-token" },
        },
    };

    test("restoring app state drops legacy credentials and roster data", () => {
        const provisioning = new Provisioning({
            orgs: [new OrgProvisioning({ orgId: "org", metaData: { scim: { users: ["legacy-user"] } } })],
        });
        const restored = new AppState().fromRaw({
            ...new AppState().toRaw(),
            authInfo: new AuthInfo({ provisioning }).toRaw(),
            orgs: [legacy],
        });
        assert.ok(!restored.toJSON().includes("legacy-token"));
        assert.ok(!restored.toJSON().includes("legacy-user"));
    });

    test("restoring legacy app state preserves cached Space revisions", () => {
        const restored = new AppState().fromRaw({ orgs: [{ ...legacy, revision: "unchanged" }] });
        assert.equal(restored.orgs[0].revision, "unchanged");
    });

    test("Space updates send a single request without cached directory settings", async () => {
        const requests: Request[] = [];
        const client = new Client(new AppState(), {
            async send(req) {
                requests.push(req);
                return Object.assign(new Response(), { result: legacy });
            },
        });
        const result = await client.updateOrg(new Org().fromRaw(legacy));
        assert.deepEqual(
            requests.map((req) => req.method),
            ["updateOrg"]
        );
        assert.equal(requests[0].params![0].directory, undefined);
        assert.equal(result.toRaw().directory, undefined);
    });
});
