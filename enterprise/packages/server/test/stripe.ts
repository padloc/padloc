import { assert } from "chai";
import { suite, test } from "mocha";
import Stripe from "stripe";
import { Org, OrgMember } from "@padloc/core/src/org";
import { AccountProvisioning, OrgFeatures, OrgProvisioning, ProvisioningStatus } from "@padloc/core/src/provisioning";
import { MemoryStorage } from "@padloc/core/src/storage";
import { StripeProvisioner, StripeProvisionerConfig } from "../src/provisioning/stripe";

suite("Stripe organization provisioning", () => {
    test("freezes an owner-only organization on individual plans and restores it on Family", async () => {
        const storage = new MemoryStorage();
        const org = new Org();
        org.id = "org";
        org.members = [new OrgMember({ email: "owner@example.com" })];
        await storage.save(org);

        const config = new StripeProvisionerConfig();
        config.secretKey = "sk_test_placeholder";
        const provisioner = new StripeProvisioner(config, storage);
        const account = new AccountProvisioning({ email: "owner@example.com" });
        const existing = new OrgProvisioning({ orgId: org.id });
        const tiers = ["premium", "family"];
        const prices = tiers.map((tier) => ({
            product: { id: tier, metadata: { tier } },
            recurring: { interval: "month", interval_count: 1 },
        }));
        Object.assign(provisioner["_stripe"].prices, { list: () => prices });
        await provisioner["_loadPlans"]();
        provisioner["_getOrgFeatures"] = async () => new OrgFeatures();

        const statusFor = (tier: string) => {
            const item = { price: { product: tier }, quantity: tier === "family" ? 5 : 1 };
            const subscription = { status: "active", items: { data: [item] } };
            const customer = { subscriptions: { data: tier === "free" ? [] : [subscription] } } as Stripe.Customer;
            return provisioner["_getOrgProvisioning"](account, customer, existing);
        };

        for (const tier of ["premium", "free"]) {
            const result = await statusFor(tier);
            assert.equal(result.status, ProvisioningStatus.Frozen);
            assert.include(result.statusMessage, "read-only");
            assert.include(result.statusMessage, "doesn't support sharing");
        }
        assert.equal((await statusFor("family")).status, ProvisioningStatus.Active);
    });
});
