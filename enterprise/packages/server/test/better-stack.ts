import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { ErrorCode } from "@padloc/core/src/error";
import { BetterStackLogger, BetterStackLoggerConfig } from "../src/logging/better-stack";

suite("Better Stack logger", () => {
    test("only delivers allowlisted fields for request and uncaught errors", async () => {
        const fetch = globalThis.fetch;
        const deliveries: { url: string; token: string | null; body: Record<string, unknown> }[] = [];
        try {
            globalThis.fetch = async (input, init) => {
                deliveries.push({
                    url: String(input),
                    token: new Headers(init?.headers).get("authorization"),
                    body: JSON.parse(String(init?.body)),
                });
                return new Response(null, { status: 202 });
            };
            const config = new BetterStackLoggerConfig();
            config.host = "test.betterstackdata.com";
            config.token = "test-token";
            const logger = new BetterStackLogger(config);
            logger.log("login", { error: { code: ErrorCode.SERVER_ERROR } });
            const request = { method: "startAuthRequest", params: [{ email: "private@example.test" }] };
            const error = { code: ErrorCode.SERVER_ERROR, message: "private message", stack: "private stack" };
            logger.log("error", { error, request });
            logger.log("error", { kind: "uncaught_exception", error });
            logger.log("error", { error: { code: "private-code" }, request: { method: "private-method" } });
            await logger.flush();

            assert.equal(deliveries.length, 3);
            assert.deepEqual(
                deliveries.map(({ body: { dt, ...body } }) => {
                    assert.equal(typeof dt, "string");
                    return body;
                }),
                [
                    {
                        event: "padloc_reportable_error",
                        level: "error",
                        kind: "request",
                        code: "server_error",
                        method: "startAuthRequest",
                    },
                    {
                        event: "padloc_reportable_error",
                        level: "error",
                        kind: "uncaught_exception",
                        code: "server_error",
                    },
                    { event: "padloc_reportable_error", level: "error", kind: "request", code: "unknown_error" },
                ]
            );
            assert.ok(
                deliveries.every(
                    ({ url, token }) => url === "https://test.betterstackdata.com/" && token === "Bearer test-token"
                )
            );
        } finally {
            globalThis.fetch = fetch;
        }
    });
});
