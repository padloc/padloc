import { assert } from "chai";
import { suite, test } from "mocha";
import { DeviceInfo } from "../src/platform";
import { Account } from "../src/account";
import { AuthInfo } from "../src/api";
import { MemoryAttachmentStorage } from "../src/attachment";
import { Auth, Authenticator, AuthenticatorInfo, AuthenticatorStatus, AuthPurpose, AuthType } from "../src/auth";
import { StubMessenger } from "../src/messenger";
import { Provisioning } from "../src/provisioning";
import { Server, ServerConfig } from "../src/server";
import { Session } from "../src/session";
import { MemoryStorage } from "../src/storage";
import { Request } from "../src/transport";

suite("Authenticator metadata", () => {
    test("getAuthInfo serializes only public metadata for every provider and enrollment status", async () => {
        const auth = new Auth();
        for (const type of Object.values(AuthType)) {
            for (const status of Object.values(AuthenticatorStatus)) {
                auth.authenticators.push(
                    new Authenticator({
                        id: `${type}-${status}`,
                        type,
                        status,
                        description: "Test device",
                        purposes: [AuthPurpose.AccessKeyStore],
                        device: new DeviceInfo(),
                        lastUsed: new Date(),
                        state: {
                            secret: "private test data",
                            registrationInfo: { credentialID: "id", credentialPublicKey: "key" },
                            registrationOptions: { rp: { id: "vault.example" } },
                        },
                    })
                );
            }
        }
        const server = new Server(
            new ServerConfig(),
            new MemoryStorage(),
            new StubMessenger(),
            undefined,
            [],
            new MemoryAttachmentStorage()
        );
        const controller = server.makeController({
            id: "request",
            auth,
            account: new Account(),
            session: new Session(),
            provisioning: new Provisioning(),
        });
        const request = new Request();
        request.method = "getAuthInfo";
        const response = await controller.process(request);
        const expected = auth.authenticators.map(
            ({ created, lastUsed, id, type, status, description, purposes, device }) =>
                new AuthenticatorInfo({ created, lastUsed, id, type, status, description, purposes, device }).toRaw()
        );
        assert.deepEqual(response.authenticators, expected);

        // Clients reading a snapshot or response from an older server must also drop provider state.
        const legacy = { ...response, authenticators: auth.authenticators.map((a) => a.toRaw()) };
        assert.deepEqual(new AuthInfo().fromRaw(legacy).toRaw().authenticators, response.authenticators);
    });
});
