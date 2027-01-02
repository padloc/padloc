import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { OrgProvisioning, Provisioning } from "../src/provisioning";

suite("Feature availability", () => {
    test("the same cached policy can be used with and without a capability", () => {
        const org = new OrgProvisioning({ orgId: "team" });
        org.features.directorySync.messageOwner = { type: "plain", content: "Owner message" };
        org.features.addVault.disabled = true;
        const policy = new Provisioning({ orgs: [org] });
        const original = policy.toJSON();

        const restricted = policy.withCapabilities(new Set(["passkeys"]));
        const feature = restricted.orgs[0].features.directorySync;
        assert.ok(feature.hidden && feature.disabled);
        assert.deepEqual(feature.messageOwner, org.features.directorySync.messageOwner);
        assert.ok(restricted.orgs[0].features.addVault.disabled);
        assert.equal(policy.toJSON(), original);

        const supported = policy.withCapabilities(new Set(["passkeys", "directorySync"]));
        assert.equal(supported.toJSON(), original);
        assert.ok(feature.hidden && feature.disabled);
    });
});
