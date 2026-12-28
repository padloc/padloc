import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { AuthInfo } from "../src/api";
import { AppState } from "../src/app";
import { Client } from "../src/client";
import { Org } from "../src/org";
import { OrgProvisioning, Provisioning } from "../src/provisioning";
import { Request, Response } from "../src/transport";

suite("Directory compatibility", () => {
    const preferences = { syncProvider: "scim", syncMembers: true, syncGroups: false };
    const legacy = {
        ...Object.assign(new Org(), { id: "org" }).toRaw(),
        directory: { ...preferences, scim: { secretToken: "legacy-token" } },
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

    test("invalidates pre-management Space revisions exactly once", () => {
        const raw = new AppState().toRaw();
        delete raw.directoryCacheVersion;
        raw.orgs = [{ ...legacy, revision: "unchanged" }];
        const upgraded = new AppState().fromRaw(raw);
        assert.equal(upgraded.orgs[0].revision, "");
        upgraded.orgs[0].revision = "fresh";
        assert.equal(new AppState().fromJSON(upgraded.toJSON()).orgs[0].revision, "fresh");
    });

    for (const modern of [false, true]) {
        test(
            modern ? "new servers get only org data" : "older servers keep their preferences on unrelated edits",
            async () => {
                const requests: Request[] = [];
                const state = new AppState();
                state.authInfo = new AuthInfo({ serverCapabilities: modern ? ["directorySettings"] : [] });
                const client = new Client(state, {
                    async send(req) {
                        requests.push(req);
                        return Object.assign(new Response(), { result: legacy });
                    },
                });
                const result = await client.updateOrg(new Org().fromRaw(legacy));
                assert.deepEqual(
                    requests.map((req) => req.method),
                    modern ? ["updateOrg"] : ["getOrg", "updateOrg"]
                );
                assert.deepEqual(requests[requests.length - 1].params![0].directory, modern ? undefined : preferences);
                assert.equal(result.toRaw().directory, undefined);
            }
        );
    }
});
