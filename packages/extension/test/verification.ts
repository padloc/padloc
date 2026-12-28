import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { App } from "@padloc/core/src/app";
import { AuthInfo } from "@padloc/core/src/api";
import { KeyStoreEntryInfo } from "@padloc/core/src/key-store";
import { Account } from "@padloc/core/src/account";
import { Authenticator, AuthenticatorInfo, AuthenticatorStatus, AuthPurpose, AuthType } from "@padloc/core/src/auth";
import { getPlatform, setPlatform, StubPlatform } from "@padloc/core/src/platform";
import { WebCryptoProvider } from "@padloc/app/src/lib/crypto";
import { Passkey } from "@padloc/core/src/passkey";
import { signAssertion } from "@padloc/core/src/passkeys/authenticator";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { createPasskey } from "../src/passkeys/credential";
import { checkPassword, registerLocal, checkDevice } from "../src/passkeys/verification";
import { VerificationStore } from "../src/passkeys/verification-store";
import { LocalVerification } from "../src/passkeys/local-verification";

const origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const challenge = { expectedOrigin: origin, expectedRPID: origin, expectedChallenge: "AQID" };
const credential = { id: "AQ", publicKey: "Ag", rpId: "vault.example" };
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
        remove: async (key: string) => {
            delete records[key];
        },
        set: async (values: object) => {
            Object.assign(records, values);
        },
    };
    return { records, area };
}

suite("Local passkey verification", () => {
    const previous = getPlatform();
    const env = process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID;
    before(() => {
        setPlatform(Object.assign(new StubPlatform(), { crypto: new WebCryptoProvider() }));
        process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID = credential.rpId;
    });
    after(() => {
        setPlatform(previous);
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

    test("extracts only active unlock public keys from new and legacy responses", () => {
        const auth = new Authenticator({
            id: "id",
            type: AuthType.WebAuthnPlatform,
            status: AuthenticatorStatus.Active,
            purposes: [AuthPurpose.AccessKeyStore],
            state: {
                registrationInfo: { credentialID: credential.id, credentialPublicKey: credential.publicKey },
                registrationOptions: { rp: { id: credential.rpId }, challenge: "sensitive" },
            },
        });
        for (const raw of [auth.toRaw(), auth.info.toRaw()]) {
            const info = new AuthenticatorInfo().fromRaw(raw);
            assert.deepEqual(info.platformCredential, credential);
            assert.ok(!("state" in info.toRaw()));
        }
        assert.ok(!("state" in auth.info.toRaw()));
        auth.status = AuthenticatorStatus.Revoked;
        assert.equal(auth.info.platformCredential, undefined);
        auth.status = AuthenticatorStatus.Active;
        auth.purposes = [AuthPurpose.Login];
        assert.equal(auth.info.platformCredential, undefined);
    });

    test("imports only the enrollment linked to this browser's saved key store during sync", async () => {
        const account = await makeAccount();
        const store = new VerificationStore(storage().area as any);
        const info = new AuthInfo({
            authenticators: [new AuthenticatorInfo({ id: "device", platformCredential: credential })],
            keyStoreEntries: [new KeyStoreEntryInfo({ accountId: account.id, id: "entry", authenticatorId: "device" })],
        });
        const saved = { keyStoreId: "entry", authenticatorId: "device" };
        const app = {
            account,
            state: { rememberedMasterKey: saved },
            api: { getAuthInfo: async () => new AuthInfo().fromRaw(info.toRaw()) },
            setState: () => {},
            save: async () => {},
        };
        const platform = getPlatform();
        platform.passkeyVerification = {
            mode: async () => "password",
            subscribe: () => () => {},
            manage: async () => {},
            reuse: store.reuse.bind(store),
        };
        try {
            await App.prototype.fetchAuthInfo.call(app as unknown as App);
            assert.deepEqual(await store.read(account, origin), credential);
            saved.keyStoreId = "other";
            await App.prototype.fetchAuthInfo.call(app as unknown as App);
            assert.equal(await store.read(account, origin), null);
        } finally {
            delete platform.passkeyVerification;
        }
    });

    test("scopes imported keys to the account and RP and preserves independent settings", async () => {
        const { area, records } = storage();
        const store = new VerificationStore(area as any);
        const account = await makeAccount();
        await store.reuse(account, { ...credential, rpId: "unrelated.example" });
        assert.equal(await store.read(account, origin), null);
        await store.reuse(account, credential);
        assert.deepEqual(await store.read(account, origin), credential);
        await store.reuse(account);
        assert.equal(await store.read(account, origin), null);
        await store.reuse(account, credential);
        const other = await makeAccount();
        other.id = "other";
        assert.equal(await store.read(other, origin), null);
        await store.save(account, null);
        await store.reuse(account, credential);
        assert.equal(await store.read(account, origin), null);
        const local = { ...credential, rpId: origin };
        await store.save(account, local);
        assert.deepEqual(await store.read(account, origin), local);
        assert.equal(await store.read(account, "another-extension"), null);
        assert.doesNotMatch(JSON.stringify(records), /publicKey|vault.example/);
        const keys = Object.keys(records);
        records[keys[1]] = records[keys[0]];
        assert.equal(await store.read(account, origin), null);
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

    test("changes verification only after checking the enrolled device or the master password", async () => {
        const account = await makeAccount();
        const { area } = storage();
        const store = new VerificationStore(area as any);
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
            credential.rpId,
            true,
            async (p) => {
                key = p;
            }
        );
        const enrollment = await registerLocal(
            { ...challenge, expectedRPID: credential.rpId },
            {
                id: registration.id,
                rawId: registration.id,
                type: "public-key",
                authenticatorAttachment: "platform",
                response: registration,
                clientExtensionResults: {},
            }
        );
        await store.save(account, enrollment, true);
        const api = { runtime: { getURL: () => origin + "/" }, storage: { local: area } };
        const worker = new LocalVerification(api as any, async () => account);
        for (const method of ["device", "password"]) {
            await store.save(account, enrollment);
            const prompts: any[] = [];
            let receive!: (value: unknown) => void;
            const port = {
                onMessage: { addListener: (cb: typeof receive) => (receive = cb), removeListener: () => {} },
                onDisconnect: { addListener: () => {}, removeListener: () => {} },
                postMessage: ({ verification }: any) => prompts.push(verification),
            };
            const next = async () => {
                for (let i = 0; i < 200 && !prompts.length; i++)
                    await new Promise((resolve) => setTimeout(resolve, 10));
                return prompts.shift();
            };
            const result = worker.request({
                unlockId: "unlock",
                accountId: account.id,
                port: port as any,
                mode: method === "device" ? "password" : "session",
            });
            const check = await next();
            assert.equal(check.stage, "verify");
            assert.equal(check.rpId, credential.rpId);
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
                    rpId: credential.rpId,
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
