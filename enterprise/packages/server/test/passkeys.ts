import { strict as assert } from "assert";
import { suite, test, beforeEach, afterEach } from "mocha";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import {
    AccountProvisioning,
    BasicProvisioner,
    OrgProvisioning,
    ProvisioningStatus,
} from "@padloc/core/src/provisioning";
import { MemoryStorage } from "@padloc/core/src/storage";
import { getIdFromEmail } from "@padloc/core/src/util";
import { NodePlatform } from "@padloc/server/src/platform/node";
import { StripeProvisioner, StripeProvisionerConfig } from "../src/provisioning/stripe";

suite("Passkey provisioning", () => {
    const previous = getPlatform();
    const user = { email: "test@example.test", accountId: "test" };
    beforeEach(() => setPlatform(new NodePlatform()));
    afterEach(() => setPlatform(previous));

    function fixture(tier: string) {
        const storage = new MemoryStorage();
        const config = Object.assign(new StripeProvisionerConfig(), { secretKey: "test-only" });
        const stripe = new StripeProvisioner(config, storage);
        const customer = {
            id: "customer",
            subscriptions: {
                data:
                    tier === "free"
                        ? []
                        : [
                              {
                                  status: "active",
                                  items: { data: [{ price: { product: tier }, quantity: 5 }] },
                              },
                          ],
            },
        };
        // Exercise the real billing sync without contacting Stripe or generating portal links.
        Object.assign(stripe, {
            _products: new Map([[tier, { tier }]]),
            _getCustomer: async () => customer,
            _stripe: {
                customers: { listPaymentMethods: async () => ({ data: [] }) },
                invoices: { retrieve: async () => ({}) },
            },
            _renderBillingPage: async () => undefined,
            _renderTier: async (name: string) => name,
        });
        return { storage, stripe };
    }

    test("self-hosted installations allow passkeys by default", async () => {
        const { account } = await new BasicProvisioner(new MemoryStorage()).getProvisioning(user);
        assert.equal(account.features.passkeys.disabled, false);
        assert.equal(new OrgProvisioning().features.passkeys.disabled, false);
    });

    for (const tier of ["free", "premium", "family", "team", "business"]) {
        test("provisions " + tier, async () => {
            const { stripe } = fixture(tier);
            const { account, orgs } = await stripe.getProvisioning(user);
            assert.equal(account.features.passkeys.disabled, tier === "free");
            if (tier === "free") {
                assert.match(account.features.passkeys.message!.content, /existing passkeys/);
                for (const plan of ["premium", "family", "team", "business"])
                    assert.ok(account.features.passkeys.message!.content.includes(plan));
            }
            if (["family", "team", "business"].includes(tier)) assert.equal(orgs[0].features.passkeys.disabled, false);
        });
    }

    test("only active eligible organizations grant personal registration to free members", async () => {
        const { stripe, storage } = fixture("free");
        const { account } = await stripe.getProvisioning(user);
        const org = new OrgProvisioning({ orgId: "org" });
        account.orgs = [org.orgId];
        await storage.save(account);
        await storage.save(org);
        assert.equal((await stripe.getProvisioning(user)).account.features.passkeys.disabled, false);
        org.status = ProvisioningStatus.Frozen;
        await storage.save(org);
        assert.equal((await stripe.getProvisioning(user)).account.features.passkeys.disabled, true);
        org.status = ProvisioningStatus.Active;
        org.features.passkeys.disabled = true;
        await storage.save(org);
        assert.equal((await stripe.getProvisioning(user)).account.features.passkeys.disabled, true);
    });

    test("cached free provisioning from before passkey support requires an upgrade", async () => {
        const { stripe, storage } = fixture("free");
        const account = new AccountProvisioning({
            ...user,
            id: await getIdFromEmail(user.email),
            metaData: { customer: {}, lastSync: Date.now() },
        });
        account.features.attachments.disabled = true;
        await storage.save(account);
        assert.equal((await stripe.getProvisioning(user)).account.features.passkeys.disabled, true);
    });
});
