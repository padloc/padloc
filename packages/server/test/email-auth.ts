import { strict as assert } from "assert";
import { suite, test, beforeEach, afterEach } from "mocha";
import { CompleteAuthRequestParams, StartAuthRequestParams } from "@padloc/core/src/api";
import { App } from "@padloc/core/src/app";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { AccountStatus, Auth, AuthPurpose, AuthRequestStatus, AuthType } from "@padloc/core/src/auth";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { ErrorCode } from "@padloc/core/src/error";
import { EmailAuthMessage, StubMessenger } from "@padloc/core/src/messenger";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { MemoryStorage } from "@padloc/core/src/storage";
import { DirectSender, Request } from "@padloc/core/src/transport";
import { getIdFromEmail } from "@padloc/core/src/util";
import { NodePlatform } from "../src/platform/node";

suite("Email authentication", () => {
    const previousPlatform = getPlatform();
    const email = "user@example.com";
    let server: Server;
    let storage: MemoryStorage;
    let messenger: StubMessenger;

    beforeEach(() => {
        setPlatform(new NodePlatform());
        storage = new MemoryStorage();
        messenger = new StubMessenger();
        server = new Server(
            new ServerConfig(),
            storage,
            messenger,
            undefined,
            [new EmailAuthServer(messenger)],
            new MemoryAttachmentStorage()
        );
    });

    afterEach(() => setPlatform(previousPlatform));

    const controller = () => server.makeController({ id: "unauthenticated-request" });
    const storedAuth = async () => storage.get(Auth, await getIdFromEmail(email));
    const verify = (id: string, code: string) =>
        controller().completeAuthRequest(new CompleteAuthRequestParams({ email, id, data: { code } }));

    async function requestCode(purpose: AuthPurpose) {
        const { id, token } = await controller().startAuthRequest(
            new StartAuthRequestParams({ email, purpose, type: AuthType.Email })
        );
        const message = messenger.lastMessage(email);
        assert.ok(message instanceof EmailAuthMessage);
        return { id, token, code: message.data.code };
    }

    for (const purpose of [AuthPurpose.Signup, AuthPurpose.Login, AuthPurpose.Recover, AuthPurpose.GetLegacyData]) {
        test(`blocks even the correct ${purpose} code after three failures`, async () => {
            if (purpose === AuthPurpose.Login) {
                const auth = new Auth(email);
                await auth.init();
                auth.accountStatus = AccountStatus.Active;
                await storage.save(auth);
            }
            const { id, code } = await requestCode(purpose);
            const wrongCode = code === "000000" ? "000001" : "000000";
            for (let tries = 1; tries <= 3; tries++) {
                await assert.rejects(verify(id, wrongCode), { code: ErrorCode.AUTHENTICATION_FAILED });
                assert.equal((await storedAuth()).authRequests[0].tries, tries);
            }
            await assert.rejects(verify(id, wrongCode), { code: ErrorCode.AUTHENTICATION_TRIES_EXCEEDED });
            await assert.rejects(verify(id, code), { code: ErrorCode.AUTHENTICATION_TRIES_EXCEEDED });
            assert.equal((await storedAuth()).authRequests[0].status, AuthRequestStatus.Started);
        });
    }

    test("a resent code has its own request ID and attempt counter", async () => {
        const first = await requestCode(AuthPurpose.Signup);
        for (let i = 0; i < 3; i++) {
            await assert.rejects(verify(first.id, "not-a-code"), { code: ErrorCode.AUTHENTICATION_FAILED });
        }
        const next = await requestCode(AuthPurpose.Signup);
        await verify(next.id, next.code);
        const auth = await storedAuth();
        assert.equal(auth.authRequests[0].id, first.id);
        assert.equal(auth.authRequests[0].tries, 3);
        assert.equal(auth.authRequests[1].id, next.id);
        assert.equal(auth.authRequests[1].status, AuthRequestStatus.Verified);
        assert.equal(auth.authRequests[1].tries, 0);
    });

    async function verifiedToken(purpose: AuthPurpose) {
        const { id, code, token } = await requestCode(purpose);
        await verify(id, code);
        return token;
    }

    test("testing an authenticator discards the test request and preserves pending requests", async () => {
        const pending = await requestCode(AuthPurpose.Signup);
        await verifiedToken(AuthPurpose.TestAuthenticator);
        assert.deepEqual(
            (await storedAuth()).authRequests.map((r) => r.id),
            [pending.id]
        );
    });

    test("signup rejects a valid token supplied only in the retired verify field", async () => {
        const token = await verifiedToken(AuthPurpose.Signup);
        const request = new Request();
        request.method = "createAccount";
        request.params = [{ account: { email }, auth: {}, verify: token }];
        const response = await server.handle(request);
        assert.equal(response.error?.code, ErrorCode.AUTHENTICATION_FAILED);
        assert.equal((await storedAuth()).authRequests[0].token, token);
    });

    test("signup, login on another device and account recovery use the current API", async function () {
        // Run all three flows with real key generation and password derivation.
        this.timeout(30000);
        const app = new App(new DirectSender(server));
        app.publish = () => {};
        await app.load(false);
        const password = "test account password";
        await app.signup({ email, name: "Test", password, authToken: await verifiedToken(AuthPurpose.Signup) });
        const accountId = app.account!.id;
        assert.ok(accountId);

        await app.logout();
        app.state.device.id = "second-device";
        await app.login({ email, password, authToken: await verifiedToken(AuthPurpose.Login) });
        assert.equal(app.account!.id, accountId);
        assert.equal((await storedAuth()).authRequests.length, 0);

        await app.recoverAccount({
            email,
            password: "new test password",
            verify: await verifiedToken(AuthPurpose.Recover),
        });
        assert.equal(app.account!.id, accountId);
        assert.equal(app.state.locked, false);
    });
});
