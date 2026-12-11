import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { StartAuthRequestParams } from "@padloc/core/src/api";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { ErrorCode } from "@padloc/core/src/error";
import { StubMessenger } from "@padloc/core/src/messenger";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { MemoryStorage } from "@padloc/core/src/storage";
import { Request } from "@padloc/core/src/transport";
import { NodePlatform } from "../src/platform/node";
import { StdLogger } from "../src/logging/std";

suite("Server error reporting", () => {
    test("logs the full storage error locally and still sends the configured email", async () => {
        const platform = getPlatform();
        const consoleError = console.error;
        const entries: unknown[] = [];
        try {
            setPlatform(new NodePlatform());
            console.error = (entry) => entries.push(entry);
            const storage = new MemoryStorage();
            storage.get = async () => {
                throw new Error("Private backend error detail");
            };
            const messenger = new StubMessenger();
            const server = new Server(
                new ServerConfig({ reportErrors: "ops@example.test" }),
                storage,
                messenger,
                new StdLogger(),
                [],
                new MemoryAttachmentStorage()
            );
            const request = new Request();
            request.method = "startAuthRequest";
            request.params = [new StartAuthRequestParams({ email: "private@example.test" }).toRaw()];

            const response = await server.handle(request);
            assert.equal(response.error?.code, ErrorCode.SERVER_ERROR);
            assert.equal(entries.length, 1);
            assert.match(JSON.stringify(entries[0]), /Private backend error detail/);
            assert.match(JSON.stringify(entries[0]), /stack/);
            assert.doesNotMatch(JSON.stringify(entries[0]), /private@example.test/);
            assert.equal(messenger.messages.length, 1);
            assert.equal(messenger.messages[0].recipient, "ops@example.test");
        } finally {
            console.error = consoleError;
            setPlatform(platform);
        }
    });
});
