import { assert } from "chai";
import { suite, test } from "mocha";
import Stripe from "stripe";
import { Org, OrgMember } from "@padloc/core/src/org";
import { AccountProvisioning, OrgFeatures, OrgProvisioning, ProvisioningStatus } from "@padloc/core/src/provisioning";
import { getIdFromEmail } from "@padloc/core/src/util";
import { MemoryStorage } from "@padloc/core/src/storage";
import { StripeProvisioner, StripeProvisionerConfig } from "../src/provisioning/stripe";
import { stripeStyles } from "../src/provisioning/stripe-styles";

async function createProvisioner(storage: MemoryStorage) {
    const config = new StripeProvisionerConfig();
    config.secretKey = "sk_test_placeholder";
    const provisioner = new StripeProvisioner(config, storage);
    const tiers = ["premium", "family"];
    const prices = tiers.map((tier) => ({
        product: { id: tier, metadata: { tier } },
        recurring: { interval: "month", interval_count: 1 },
    }));
    Object.assign(provisioner["_stripe"].prices, { list: () => prices });
    await provisioner["_loadPlans"]();
    return provisioner;
}

suite("Stripe organization provisioning", () => {
    test("refreshes cached anchor-only plan styles once, even after a recent sync", async () => {
        const storage = new MemoryStorage();
        const provisioner = await createProvisioner(storage);
        provisioner.config.url = "https://example.com";
        provisioner["_signPortalParams"] = async () => {};
        const email = "owner@example.com";
        const customer = { id: "customer", subscriptions: { data: [] } };
        let refreshes = 0;
        Object.assign(provisioner["_stripe"].customers, {
            retrieve: async () => {
                refreshes++;
                return customer;
            },
            listPaymentMethods: async () => ({ data: [] }),
        });
        await storage.save(
            new AccountProvisioning({
                id: await getIdFromEmail(email),
                email,
                accountId: "owner",
                billingPage: { type: "html", content: "", styles: "a.plan-action { display: block; }" },
                metaData: { customer, billingPageVersion: 51, lastSync: Date.now() },
            })
        );

        const { account } = await provisioner.getProvisioning({ email });
        assert.equal(refreshes, 1);
        assert.equal(account.billingPage?.styles, stripeStyles);
        assert.equal(account.features.createOrg.message?.styles, stripeStyles);
        assert.include(account.features.createOrg.message!.content, "Try for 30 days");

        await provisioner.getProvisioning({ email });
        assert.equal(refreshes, 1);
    });

    test("uses the refreshed subscription for the Family upgrade link after switching to Premium", async () => {
        const storage = new MemoryStorage();
        const provisioner = await createProvisioner(storage);
        provisioner.config.url = "https://example.com";
        provisioner["_signPortalParams"] = async () => {};
        const customer = (product: string) => {
            const price = { product, recurring: { interval: "month" } };
            return { id: "customer", subscriptions: { data: [{ status: "active", items: { data: [{ price }] } }] } };
        };
        Object.assign(provisioner["_stripe"].customers, {
            retrieve: async () => customer("premium"),
            listPaymentMethods: async () => ({ data: [] }),
        });
        Object.assign(provisioner["_stripe"].invoices, { retrieve: async () => null });
        const email = "owner@example.com";
        await storage.save(
            new AccountProvisioning({
                id: await getIdFromEmail(email),
                email,
                accountId: "owner",
                metaData: { customer: customer("family") },
            })
        );

        const { account } = await provisioner.getProvisioning({ email });
        const picker = account.features.createOrg.message!.content;
        assert.include(picker, "Switch to Family");
        assert.include(picker, "action=update_subscription&tier=family&interval=month");
        assert.notInclude(picker, "Manage Subscription");
    });

    test("restores the upgrade prompt after deleting an organization on Premium", async () => {
        const storage = new MemoryStorage();
        const provisioner = await createProvisioner(storage);
        const owner = { email: "owner@example.com" };
        const org = new OrgProvisioning({ orgId: "org", owner });
        const customer = { subscriptions: { data: [{ items: { data: [{ price: { product: "premium" } }] } }] } };
        const account = new AccountProvisioning({
            id: await getIdFromEmail(owner.email),
            email: owner.email,
            orgs: [org.id],
            metaData: { customer },
        });
        // Simulate a cached billing snapshot from before deletion.
        account.features.createOrg.hidden = true;
        account.features.createOrg.disabled = true;
        account.features.createOrg.message = { type: "plain", content: "Upgrade to create an organization" };
        await storage.save(account);
        await storage.save(org);
        assert.isTrue((await provisioner.getProvisioning(owner)).account.features.createOrg.hidden);

        await provisioner.orgDeleted({ id: org.id, name: "Family", revision: "1", owner });
        const { createOrg } = (await provisioner.getProvisioning(owner)).account.features;
        assert.isFalse(createOrg.hidden);
        assert.isTrue(createOrg.disabled);
        assert.deepEqual(createOrg.message, account.features.createOrg.message);
    });

    test("freezes an owner-only organization on individual plans and restores it on Family", async () => {
        const storage = new MemoryStorage();
        const org = new Org();
        org.id = "org";
        org.members = [new OrgMember({ email: "owner@example.com" })];
        await storage.save(org);

        const provisioner = await createProvisioner(storage);
        const account = new AccountProvisioning({ email: "owner@example.com" });
        const existing = new OrgProvisioning({ orgId: org.id });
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
