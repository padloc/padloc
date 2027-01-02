import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { getPlatform, setPlatform, StubPlatform } from "@padloc/core/src/platform";
import { Account } from "@padloc/core/src/account";
import { WebCryptoProvider } from "@padloc/app/src/lib/crypto";
import { Passkey } from "@padloc/core/src/passkey";
import { signAssertion } from "@padloc/core/src/passkeys/authenticator";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { createPasskey } from "../src/background/passkeys/credential";
import { checkPassword, registerLocal, checkDevice } from "../src/background/passkeys/verification";
import { VerificationStore } from "../src/lib/passkeys/verification-store";
import { LocalVerification } from "../src/background/passkeys/local-verification";

const origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const challenge = { expectedOrigin: origin, expectedRPID: origin, expectedChallenge: "AQID" };
const credential = { id: "AQ", publicKey: "Ag", rpId: origin };
const makeAccount = async () => {
    const account = new Account();
    account.id = "account";
    await account.initialize("local test password");
    return account;
};

function storage() {
    const records: Record<string, any> = {};
    const area = {
        get: async (keys: string[] | string) =>
            Object.fromEntries(
                [keys]
                    .flat()
                    .filter((k) => k in records)
                    .map((k) => [k, records[k]])
            ),
        set: async (values: object) => {
            Object.assign(records, values);
        },
    };
    return { records, area };
}

suite("Local passkey verification", () => {
    const previous = getPlatform();
    const browser = process.env.PL_EXTENSION_BROWSER;
    const env = process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID;
    before(() => {
        setPlatform(Object.assign(new StubPlatform(), { crypto: new WebCryptoProvider() }));
        process.env.PL_EXTENSION_BROWSER = "chromium";
        process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID = "vault.example";
    });
    after(() => {
        setPlatform(previous);
        if (browser === undefined) delete process.env.PL_EXTENSION_BROWSER;
        else process.env.PL_EXTENSION_BROWSER = browser;
        if (env === undefined) delete process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID;
        else process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID = env;
    });

    test("checks a password locally without replacing the live account key", async () => {
        const account = await makeAccount();
        const key = account.masterKey;
        assert.equal(await checkPassword(account, "incorrect"), false);
        assert.equal(await checkPassword(account, "local test password"), true);
        assert.equal(key, account.masterKey);
        account.lock();
        assert.equal(await checkPassword(account, "local test password"), false);
    });

    test("only uses the current account's explicit setting and local verification RP", async () => {
        const { area, records } = storage();
        const store = new VerificationStore(area);
        const account = await makeAccount();
        const key = store.key(account.id);
        const serverCredential = { ...credential, rpId: "vault.example" };
        await store.save(account, serverCredential);
        assert.equal(await store.mode(account, origin), "password");
        await store.save(account, credential);
        assert.deepEqual(await store.read(account, origin), credential);
        assert.equal(await store.read(account, "another-extension"), null);
        assert.doesNotMatch(JSON.stringify(records), /publicKey|chrome-extension/);

        // A verification record cannot be reassigned to another account, even with the same key.
        const other = account.clone();
        other.id = "other";
        records[store.key(other.id)] = records[key];
        assert.equal(await store.read(other, origin), null);

        try {
            process.env.PL_EXTENSION_BROWSER = "firefox";
            assert.equal(await store.read(account, origin), null);
            await store.save(account, serverCredential);
            assert.deepEqual(await store.read(account, origin), serverCredential);
            process.env.PL_EXTENSION_BROWSER = "safari";
            assert.equal(await store.mode(account, origin), "password");
            await store.save(account, "safari");
            assert.equal(await store.mode(account, origin), "biometric");
        } finally {
            process.env.PL_EXTENSION_BROWSER = "chromium";
        }
        await store.save(account, null);
        assert.equal(await store.mode(account, origin), "password");
    });

    test("validates real WebAuthn registration and assertions including origin, challenge, RP, signature and UV", async () => {
        let key!: Passkey;
        const registration = await createPasskey(
            {
                operation: "create",
                challenge: "AQID",
                userName: "user",
                userHandle: "AQ",
                excludeCredentials: [],
                credProps: false,
            },
            origin,
            origin,
            true,
            async (p) => {
                key = p;
            }
        );
        const attestation = {
            id: registration.id,
            rawId: registration.id,
            type: "public-key" as const,
            authenticatorAttachment: "platform" as const,
            response: registration,
            clientExtensionResults: {},
        };
        const device = await registerLocal(challenge, attestation);
        await assert.rejects(registerLocal(challenge, { ...attestation, authenticatorAttachment: "cross-platform" }));
        const get = async (userVerified: boolean) => {
            const json = new TextEncoder().encode(
                JSON.stringify({ type: "webauthn.get", origin, challenge: "AQID", crossOrigin: false })
            );
            const { authenticatorData, signature } = await signAssertion(key, {
                rpId: origin,
                userVerified,
                backedUp: true,
                clientDataHash: new Uint8Array(await crypto.subtle.digest("SHA-256", json)),
            });
            return {
                ...attestation,
                response: {
                    clientDataJSON: bytesToBase64(json),
                    authenticatorData: bytesToBase64(authenticatorData),
                    signature: bytesToBase64(signature),
                },
            };
        };
        const assertion = await get(true);
        assert.ok(await checkDevice(challenge, device, assertion));
        assert.equal(await checkDevice(challenge, { ...device, id: "wrong" }, assertion), false);
        await assert.rejects(checkDevice(challenge, device, await get(false)));
        for (const wrong of [
            { expectedOrigin: "https://example.com" },
            { expectedChallenge: "BAUG" },
            { expectedRPID: "other.example" },
        ])
            await assert.rejects(
                checkDevice(
                    { ...challenge, ...wrong },
                    wrong.expectedRPID ? { ...device, rpId: wrong.expectedRPID } : device,
                    assertion
                )
            );
        const invalid = { ...assertion, response: { ...assertion.response, signature: "AQID" } };
        assert.equal(await checkDevice(challenge, device, invalid).catch(() => false), false);
    });

    test("enrolls locally and requires the device or master password to change verification", async () => {
        const account = await makeAccount();
        const { area, records } = storage();
        const store = new VerificationStore(area);
        const api = { runtime: { getURL: () => origin + "/" }, storage: { local: area } };
        const worker = new LocalVerification(api as any, async () => account);
        const prompts: any[] = [];
        let receive!: (value: unknown) => void;
        const port = {
            onMessage: { addListener: (cb: typeof receive) => (receive = cb), removeListener: () => {} },
            onDisconnect: { addListener: () => {}, removeListener: () => {} },
            postMessage: ({ verification }: any) => prompts.push(verification),
        };
        const next = async () => {
            for (let i = 0; i < 200 && !prompts.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
            return prompts.shift();
        };
        const manage = (mode: "biometric" | "password" | "session") =>
            worker.request({ unlockId: "unlock", accountId: account.id, port: port as any, mode });

        const enrollmentResult = manage("biometric");
        const initial = await next();
        assert.equal(initial.stage, "verify");
        assert.equal(initial.deviceId, undefined);
        receive({ verificationReply: { action: "password", password: "local test password" } });
        const prompt = await next();
        assert.equal(prompt.stage, "enroll");
        assert.equal(prompt.rpId, origin);
        assert.notEqual(prompt.challenge, initial.challenge);
        assert.deepEqual(records, {});

        let key!: Passkey;
        const registration = await createPasskey(
            {
                operation: "create",
                challenge: prompt.challenge,
                userName: "user",
                userHandle: "AQ",
                excludeCredentials: [],
                credProps: false,
            },
            origin,
            prompt.rpId,
            true,
            async (p) => {
                key = p;
            }
        );
        receive({
            verificationReply: {
                action: "device",
                response: {
                    id: registration.id,
                    rawId: registration.id,
                    type: "public-key",
                    authenticatorAttachment: "platform",
                    response: registration,
                    clientExtensionResults: {},
                },
            },
        });
        assert.equal(await enrollmentResult, true);
        assert.deepEqual(Object.keys(records), [store.key(account.id)]);
        const enrollment = await store.read(account, origin);
        assert.ok(enrollment && typeof enrollment === "object");
        assert.equal(enrollment.id, registration.id);
        for (const method of ["device", "password"]) {
            if (method === "password") await store.save(account, enrollment);
            const result = manage(method === "device" ? "password" : "session");
            const check = await next();
            assert.equal(check.stage, "verify");
            assert.equal(check.rpId, origin);
            assert.equal(check.deviceId, enrollment.id);
            assert.deepEqual(await store.read(account, origin), enrollment);
            receive({ verificationReply: { action: "device", response: {} } });
            const retry = await next();
            assert.equal(retry.error, true);
            assert.notEqual(retry.challenge, check.challenge);
            assert.deepEqual(await store.read(account, origin), enrollment);
            if (method === "device") {
                const clientData = new TextEncoder().encode(
                    JSON.stringify({ type: "webauthn.get", origin, challenge: retry.challenge, crossOrigin: false })
                );
                const { authenticatorData, signature } = await signAssertion(key, {
                    rpId: origin,
                    userVerified: true,
                    backedUp: true,
                    clientDataHash: new Uint8Array(await crypto.subtle.digest("SHA-256", clientData)),
                });
                receive({
                    verificationReply: {
                        action: "device",
                        response: {
                            id: registration.id,
                            rawId: registration.id,
                            type: "public-key",
                            clientExtensionResults: {},
                            authenticatorAttachment: "platform",
                            response: {
                                clientDataJSON: bytesToBase64(clientData),
                                authenticatorData: bytesToBase64(authenticatorData),
                                signature: bytesToBase64(signature),
                            },
                        },
                    },
                });
            } else receive({ verificationReply: { action: "password", password: "local test password" } });
            assert.equal(await result, true);
            assert.equal(await store.mode(account, origin), method === "device" ? "password" : "session");
            assert.equal(await worker.usesSession(account), method === "password");
            assert.equal(await worker.usesSession(await makeAccount()), false);
        }
    });

    test("accepts inline verification only from the bound toolbar popup, cancels on lock and cannot replay a response", async () => {
        const account = await makeAccount();
        let url = "";
        const api = {
            storage: { local: storage().area },
            runtime: { id: "extension", getURL: (path: string) => origin + "/" + path.replace(/^\//, "") },
            windows: { get: async () => ({ focused: true }) },
            action: {
                setPopup: async ({ popup }: { popup: string }) => {
                    if (popup.includes("?")) url = origin + "/" + popup;
                },
                openPopup: async () => {},
            },
            tabs: { get: async () => ({ active: true, url: "https://site.test", windowId: 1 }) },
        };
        const worker = new LocalVerification(api as any, async (id) => (id === "unlock" ? account : undefined));
        const request = {
            origin: "https://site.test",
            operation: "get" as const,
            unlockId: "unlock",
            tabId: 1,
            signal: new AbortController().signal,
        };
        const old = process.env.PL_EXTENSION_INLINE_PICKER;
        process.env.PL_EXTENSION_INLINE_PICKER = "1";
        try {
            for (const cancel of [true, false]) {
                url = "";
                const result = worker.request(request);
                await new Promise((resolve) => setImmediate(resolve));
                assert.ok(url);
                const prompts: any[] = [];
                let closed = 0;
                let send!: (value: unknown) => void;
                const port = (id: number) =>
                    ({
                        name: "padloc-verification:" + new URL(url).searchParams.get("verify"),
                        sender: { url, id: "extension", tab: id === 3 ? { id, windowId: 1 } : undefined, frameId: 0 },
                        disconnect: () => closed++,
                        onDisconnect: { addListener: () => {}, removeListener: () => {} },
                        onMessage: {
                            addListener: (fn: typeof send) => {
                                send = fn;
                            },
                            removeListener: () => {},
                        },
                        postMessage: (msg: any) => prompts.push(msg),
                    } as any);
                worker.connect(port(3));
                worker.connect(port(2));
                await new Promise((resolve) => setImmediate(resolve));
                assert.equal(closed, 1);
                assert.equal(prompts.length, 1);
                assert.equal(prompts[0].verification.origin, request.origin);
                assert.equal(await worker.request(request), false);
                send({ verificationReply: { action: "password", password: "local test password" } });
                if (cancel) worker.cancel();
                assert.equal(await result, !cancel);
                worker.connect(port(2));
                assert.equal(closed, 3);
            }
        } finally {
            if (old === undefined) delete process.env.PL_EXTENSION_INLINE_PICKER;
            else process.env.PL_EXTENSION_INLINE_PICKER = old;
        }
    });
});
