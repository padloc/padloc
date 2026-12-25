import { strict as assert } from "assert";
import { Server } from "http";
import { AddressInfo } from "net";
import { suite, test, beforeEach, afterEach } from "mocha";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { NodePlatform } from "@padloc/server/src/platform/node";
import { Provisioning } from "@padloc/core/src/provisioning";
import { MemoryStorage } from "@padloc/core/src/storage";
import { EnterpriseConfig } from "../src/config";
import { StripeProvisioner } from "../src/provisioning/stripe";

class TestStripeProvisioner extends StripeProvisioner {
    lookups = 0;
    syncs = 0;
    fail = false;

    async getProvisioning() {
        this.lookups++;
        return new Provisioning();
    }

    protected async _syncBilling() {
        if (this.fail) {
            throw new Error("private details");
        }
        this.syncs++;
    }
}

suite("Stripe provisioning HTTP", () => {
    const previousPlatform = getPlatform();
    let stripe: TestStripeProvisioner;
    let server: Server;
    let base: string;
    const email = "member@example.test";

    beforeEach(async () => {
        setPlatform(new NodePlatform());
        const config = new EnterpriseConfig().fromEnv({
            PL_PROVISIONING_STRIPE_SECRET_KEY: "placeholder",
            PL_PROVISIONING_STRIPE_PORTAL_SECRET: Buffer.alloc(32, 3).toString("base64"),
        });
        stripe = new TestStripeProvisioner(config.provisioning.stripe!, new MemoryStorage());
        server = stripe["_createServer"]();
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        setPlatform(previousPlatform);
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    });

    test("invalid portal links stop before account lookup", async () => {
        for (const suffix of ["", "&ts=1&sig=expired"]) {
            const response = await fetch(`${base}/portal?email=${email}${suffix}`);
            assert.equal(response.status, 401);
            assert.equal(await response.text(), "Invalid or expired url!");
        }
        assert.equal(stripe.lookups, 0);
    });

    test("valid portal links still redirect to a billing session", async () => {
        const provisioning = new Provisioning();
        provisioning.account.accountId = "account";
        provisioning.account.email = email;
        stripe.getProvisioning = async () => provisioning;
        const destination = "https://billing.example.test/session";
        Object.assign(stripe, {
            _getCustomer: async () => ({ id: "customer" }),
            _getStripeUrl: async () => destination,
        });
        stripe.config.url = base;
        const url = await stripe["_getPortalUrl"](provisioning.account);
        const response = await fetch(url, { redirect: "manual" });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), destination);
    });

    test("a failed billing update does not prevent subsequent Stripe webhooks", async () => {
        const sendEvent = () =>
            fetch(base + "/stripe_webhooks", {
                method: "POST",
                body: JSON.stringify({ type: "customer.updated", data: { object: { email, metadata: {} } } }),
            });

        stripe.fail = true;
        const failed = await sendEvent();
        assert.equal(failed.status, 500);
        assert.equal(await failed.text(), "");

        stripe.fail = false;
        assert.equal((await sendEvent()).status, 200);
        assert.equal(stripe.syncs, 1);
    });
});
