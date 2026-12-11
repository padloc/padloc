import { strict as assert } from "assert";
import { once } from "events";
import { AddressInfo } from "net";
import { suite, test } from "mocha";
import { HTTPReceiver, HTTPReceiverConfig } from "../src/transport/http";

suite("Server health endpoint", () => {
    async function withReceiver(checks: (() => Promise<void>)[], run: (base: string) => Promise<void>) {
        const config = new HTTPReceiverConfig();
        config.port = 0;
        config.host = "127.0.0.1";
        config.healthCheckPath = "/ready";
        const listener = new HTTPReceiver(config, checks).listen(async () => {
            throw new Error("Readiness checks must not reach the API handler");
        });
        try {
            await once(listener, "listening");
            await run(`http://127.0.0.1:${(listener.address() as AddressInfo).port}`);
        } finally {
            await new Promise<void>((resolve) => listener.close(() => resolve()));
        }
    }

    test("checks all dependencies and shares results across requests", async () => {
        const calls = [0, 0, 0];
        const checks = calls.map((_, index) => async () => {
            calls[index]++;
        });
        await withReceiver(checks, async (base) => {
            const responses = await Promise.all([fetch(`${base}/ready`), fetch(`${base}/ready?probe=1`)]);
            assert.deepEqual(
                responses.map((response) => response.status),
                [200, 200]
            );
            assert.equal(responses[0].headers.get("cache-control"), "no-store");
            assert.equal((await fetch(`${base}/healthcheck`)).status, 405);
            assert.deepEqual(calls, [1, 1, 1]);
        });
    });

    test("returns an empty 503 when any dependency fails", async () => {
        await withReceiver(
            [
                async () => {},
                async () => {
                    throw new Error("Private backend details");
                },
                async () => {},
            ],
            async (base) => {
                const response = await fetch(`${base}/ready`);
                assert.equal(response.status, 503);
                assert.equal(await response.text(), "");
            }
        );
    });
});
