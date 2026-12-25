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
    const valid = { email: "member@example.test" };
    const authorization = "Bearer test-key";

    beforeEach(async () => {
        setPlatform(new NodePlatform());
        const config = new EnterpriseConfig().fromEnv({
            PL_PROVISIONING_STRIPE_SECRET_KEY: "placeholder",
            PL_PROVISIONING_STRIPE_PORTAL_SECRET: Buffer.alloc(32, 3).toString("base64"),
            PL_PROVISIONING_STRIPE_SYNC_KEY: "test-key",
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

    async function sync(body: unknown, key = authorization) {
        const response = await fetch(base + "/sync", {
            method: "POST",
            headers: { Authorization: key },
            body: JSON.stringify(body),
        });
        return { status: response.status, text: await response.text() };
    }

    test("invalid portal links stop before account lookup", async () => {
        for (const suffix of ["", "&ts=1&sig=expired"]) {
            const response = await fetch(base + "/portal?email=member@example.test" + suffix);
            assert.equal(response.status, 401);
            assert.equal(await response.text(), "Invalid or expired url!");
        }
        assert.equal(stripe.lookups, 0);
        assert.equal((await sync(valid)).status, 200);
    });

    test("valid portal links still redirect to a billing session", async () => {
        const provisioning = new Provisioning();
        provisioning.account.accountId = "account";
        provisioning.account.email = valid.email;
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

    test("manual sync requires a configured key and valid bearer credentials", async () => {
        assert.equal((await sync(null, "")).status, 401);
        assert.equal((await sync(valid, "Bearer bad-key!")).status, 401);
        stripe.config.syncKey = undefined;
        assert.equal((await sync(valid)).status, 404);
        assert.equal(stripe.lookups, 0);
        assert.equal(stripe.syncs, 0);
    });

    test("rejects malformed sync bodies and accepts a subsequent valid request", async () => {
        for (const body of [null, [], 42, {}, { email: " " }, { email: 1 }, { ...valid, accountId: [] }]) {
            assert.equal((await sync(body)).status, 400);
        }
        assert.equal(stripe.lookups, 0);
        assert.equal((await sync(valid)).status, 200);
        assert.equal(stripe.syncs, 1);
    });

    test("billing failures are isolated to the current request", async () => {
        stripe.fail = true;
        assert.deepEqual(await sync(valid), { status: 500, text: "" });
        stripe.fail = false;
        assert.equal((await sync(valid)).status, 200);
        assert.equal(stripe.syncs, 1);
    });
});
