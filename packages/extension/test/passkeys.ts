import { credentialVaults } from "@padloc/core/src/credential-selection";
import { strict as assert } from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { decodeCBOR } from "@levischuck/tiny-cbor";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { Passkey } from "@padloc/core/src/passkey";
import { StubPlatform, getPlatform, setPlatform } from "@padloc/core/src/platform";
import { Account, UnlockedAccount } from "@padloc/core/src/account";
import { App } from "@padloc/core/src/app";
import { Org, OrgMember, OrgMemberStatus } from "@padloc/core/src/org";
import { Vault } from "@padloc/core/src/vault";
import { matchingPasskeys, registrationItems } from "@padloc/core/src/passkeys/items";
import { suite, test } from "mocha";
import { generatePasskey } from "@padloc/core/src/passkeys/authenticator";
import { PasskeyProvider } from "../src/background/passkeys/provider";
import { createPasskey, usePasskey } from "../src/background/passkeys/credential";
import {
    ApprovalDetails,
    CeremonyResult,
    activatedCeremonyPort,
    approvalPortPrefix,
    ceremonyPort,
    fromBase64Url,
    isPasskeyRequest,
    passkeyOrigin,
    relyingParty,
    toBase64Url,
} from "../src/lib/passkeys/protocol";

suite("Website passkey credentials", () => {
    test("binds Firefox and Safari requests to the sender origin without relaxing Chromium lifecycle checks", () => {
        const origin = "https://login.example.test";
        const sender = { origin, url: origin + "/login" };
        assert.equal(passkeyOrigin(sender, "chromium"), undefined);
        assert.equal(passkeyOrigin({ ...sender, documentLifecycle: "active" }, "chromium"), origin);
        assert.equal(passkeyOrigin(sender, "unknown"), undefined);
        for (const target of ["firefox", "safari", "chromium"]) {
            assert.equal(passkeyOrigin({ ...sender, documentLifecycle: "cached" }, target), undefined);
            assert.equal(passkeyOrigin({ ...sender, documentLifecycle: "prerender" }, target), undefined);
        }
        for (const target of ["safari", "firefox"]) {
            assert.equal(passkeyOrigin(sender, target), origin);
            for (const url of [
                undefined,
                "invalid",
                origin + ":8443/",
                origin + ".example.org/",
                "http://login.example.test/",
            ]) {
                assert.equal(passkeyOrigin({ origin, url }, target), undefined);
            }
            assert.equal(passkeyOrigin({ url: sender.url }, target), undefined);
            assert.equal(passkeyOrigin({ origin: "null", url: "about:blank" }, target), undefined);
        }
    });

    test("a second account can sign with an ES256 credential from an encrypted shared vault", async function () {
        this.timeout(15000);
        const origin = "https://site.example.test";
        const rpId = "site.example.test";
        const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
        const userHandle = toBase64Url(new Uint8Array([4, 5, 6]));
        let passkey!: Passkey;
        const credential = await createPasskey(
            {
                operation: "create",
                rpId,
                challenge,
                userHandle,
                userName: "Fixture",
                rpName: "Example",
                userDisplayName: "Alex",
                excludeCredentials: [],
                credProps: true,
            },
            origin,
            rpId,
            true,
            async (key) => {
                passkey = key;
            }
        );

        assert.equal(JSON.stringify(credential).includes(passkey.privateKey), false);
        const authData = Buffer.from(fromBase64Url(credential.authenticatorData));
        assert.deepEqual(authData.subarray(0, 32), createHash("sha256").update(rpId).digest());
        assert.equal(authData[32], 0x5d);
        assert.equal(authData.readUInt32BE(33), 0);
        const attestation = decodeCBOR(fromBase64Url(credential.attestationObject)) as Map<string, unknown>;
        assert.equal(attestation.get("fmt"), "none");
        assert.deepEqual(attestation.get("authData"), new Uint8Array(authData));
        const idLength = authData.readUInt16BE(53);
        assert.equal(toBase64Url(authData.subarray(55, 55 + idLength)), credential.id);

        const publicKey = createPublicKey({
            key: Buffer.from(fromBase64Url(credential.publicKey)),
            format: "der",
            type: "spki",
        });
        const jwk = publicKey.export({ format: "jwk" });
        const coseKey = decodeCBOR(Uint8Array.from(authData.subarray(55 + idLength))) as Map<number, Uint8Array>;
        assert.equal(toBase64Url(coseKey.get(-2)!), jwk.x);
        assert.equal(toBase64Url(coseKey.get(-3)!), jwk.y);

        const previous = getPlatform();
        const { WebCryptoProvider } = require("@padloc/app/src/lib/crypto");
        let stored: Passkey;
        try {
            setPlatform(Object.assign(new StubPlatform(), { crypto: new WebCryptoProvider() }));
            const owner = Object.assign(new Account(), { id: "owner" });
            const reader = Object.assign(new Account(), { id: "reader" });
            await Promise.all([owner.initialize("test-only owner"), reader.initialize("test-only reader")]);
            const shared = new Vault();
            await shared.updateAccessors([owner, reader]);
            shared.items.update(new VaultItem({ id: "login", passkeys: [passkey] }));
            await shared.commit();
            const downloaded = new Vault().fromJSON(shared.toJSON());
            await downloaded.unlock(reader as UnlockedAccount);
            stored = matchingPasskeys(downloaded.items, rpId, {
                operation: "get",
                allowCredentials: [credential.id],
            })[0].passkey;
        } finally {
            setPlatform(previous);
        }
        assert.equal(stored.rpName, "Example");
        assert.equal(stored.userDisplayName, "Alex");
        assert.equal(stored.algorithm, -7);
        const assertion = await usePasskey(
            { operation: "get", rpId, challenge, allowCredentials: [] },
            origin,
            stored,
            { userVerified: false, backedUp: true }
        );
        assert.equal(assertion.id, credential.id);
        assert.equal(assertion.userHandle, userHandle);
        assert.equal(fromBase64Url(assertion.authenticatorData)[32], 0x19);
        const clientData = fromBase64Url(assertion.clientDataJSON);
        assert.deepEqual(JSON.parse(Buffer.from(clientData).toString()), {
            type: "webauthn.get",
            challenge,
            origin,
            crossOrigin: false,
        });
        const signed = Buffer.concat([
            fromBase64Url(assertion.authenticatorData),
            createHash("sha256").update(clientData).digest(),
        ]);
        assert.equal(verify("sha256", signed, publicKey, fromBase64Url(assertion.signature)), true);
    });

    test("verifies required requests once, reuses only a request-specific unlock and rejects stale approvals", async () => {
        const origin = "https://example.test";
        const { passkey } = await generatePasskey({ rpId: "example.test", userHandle: "AQ", userName: "alex" });
        const vault = Object.assign(new Vault(), { id: "personal" });
        vault.items.update(new VaultItem({ id: "login", passkeys: [passkey] }));
        vault.items.clearChanges();
        const app = {
            account: { id: "account", locked: false, mainVault: { id: vault.id } },
            state: { loggedIn: true },
            vaults: [vault],
            syncVault: async () => vault,
            updateLastUsed: async () => {},
            syncAccount: async () => {},
        } as unknown as App;

        const previous = process.env.PL_EXTENSION_BROWSER;
        process.env.PL_EXTENSION_BROWSER = "chromium";
        try {
            for (const [verification, session] of [
                ["required", "active"],
                ["required", "session"],
                ["preferred", "session"],
                ["discouraged", "session"],
                ["required", "mode-changed"],
                ["preferred", "active"],
                ["discouraged", "active"],
                ["required", "locked"],
                ["required", "locked-click"],
                ["required", "cancel"],
                ["required", "during"],
                ["required", "expired"],
                ["required", "replaced"],
                ["preferred", "shared-offline"],
                ["preferred", "shared-lost"],
                ["preferred", "shared-revoked"],
                ["preferred", "shared-current"],
                ["preferred", "private-offline"],
            ]) {
                let refreshes = 0;
                let allowed = true;
                Object.assign(vault, { org: session.startsWith("shared-") ? { id: "org" } : undefined });
                Object.assign(app, {
                    getOrg: () => ({ canRead: () => allowed, isSuspended: () => false }),
                    syncVault: async () => {
                        refreshes++;
                        if (session.endsWith("-offline") || (session === "shared-lost" && refreshes > 1)) return null;
                        if (session === "shared-revoked" && refreshes > 1) allowed = false;
                        return vault;
                    },
                });
                const locked = session === "locked" || session === "locked-click";
                let unlockId: string | undefined = locked ? undefined : "existing";
                const sessionMode = session === "session" || session === "mode-changed";
                let optedIn = sessionMode;
                let popup = "";
                let checks = 0;
                const browser = {
                    runtime: { id: "test", getURL: (path: string) => "chrome-extension://test/" + path },
                    tabs: { get: async () => ({ active: true, windowId: 1, url: origin }) },
                    windows: { get: async () => ({ focused: true, id: 1 }) },
                    action: {
                        setPopup: async (options: { popup: string }) => {
                            popup = options.popup;
                        },
                        openPopup: async () => connectPopup(),
                    },
                };
                const provider = new PasskeyProvider(
                    browser as any,
                    app,
                    (fn) => fn(),
                    async () => unlockId,
                    async (request) => {
                        checks++;
                        assert.equal(request.origin, origin);
                        assert.equal(request.unlockId, "existing");
                        assert.ok(request.port?.name.startsWith(approvalPortPrefix));
                        if (session === "during") unlockId = "other";
                        return session !== "cancel";
                    },
                    async () => optedIn
                );
                const port = (name: string, sender: object, postMessage: (value: any) => void) => {
                    let send!: (value: unknown) => void;
                    provider.connect({
                        name,
                        sender: { id: "test", ...sender },
                        postMessage,
                        onMessage: {
                            addListener: (fn: typeof send) => {
                                send = fn;
                            },
                            removeListener: () => {},
                        },
                        onDisconnect: { addListener: () => {} },
                        disconnect: () => {},
                    } as any);
                    return send;
                };
                const prompts: boolean[] = [];
                let clicked = false;
                function connectPopup() {
                    const url = browser.runtime.getURL(popup);
                    const token = new URL(url).searchParams.get("passkey");
                    let selected: string;
                    const approve = () => {
                        if (session === "expired") unlockId = undefined;
                        if (session === "replaced") unlockId = "other";
                        if (session === "mode-changed") optedIn = false;
                        clicked = true;
                        send({ action: "approve", choice: selected });
                    };
                    const send = port(
                        approvalPortPrefix + token,
                        { url },
                        (details: ApprovalDetails | { verified: true }) => {
                            if ("verified" in details) {
                                assert.equal(checks, 1);
                                assert.equal(clicked, false);
                                return setImmediate(approve);
                            }
                            prompts.push(details.locked);
                            assert.equal(!!details.promptForUnlock, details.locked && session === "locked-click");
                            if (details.locked)
                                return setImmediate(() => {
                                    unlockId = "fresh";
                                    send({ action: "resume", unlockId });
                                });
                            selected = details.choices[0].id;
                            assert.equal(
                                !!details.verifyBeforeSignIn,
                                verification === "required" && !locked && !sessionMode
                            );
                            if (details.verifyBeforeSignIn) {
                                // A premature approval cannot be replayed once verification completes.
                                queueMicrotask(() => send({ action: "approve", choice: "premature" }));
                            } else setImmediate(approve);
                        }
                    );
                }
                const result = await new Promise<CeremonyResult>((resolve) => {
                    const send = port(
                        session === "locked-click" || session === "active" ? activatedCeremonyPort : ceremonyPort,
                        { tab: { id: 1 }, frameId: 0, origin, documentLifecycle: "active" },
                        resolve
                    );
                    send({
                        operation: "get",
                        challenge: "AQID",
                        allowCredentials: [],
                        promptForUnlock: true, // A site-supplied flag has no authority.
                        userVerification: verification,
                    });
                });
                assert.equal(checks, verification === "required" && !locked && !sessionMode ? 1 : 0);
                if (session === "shared-offline") {
                    assert.equal(result.status, "native");
                    assert.deepEqual(prompts, []);
                    continue;
                }
                if (session.startsWith("shared-")) {
                    assert.equal(refreshes, 2);
                    if (session !== "shared-current") {
                        assert.ok(clicked);
                        assert.equal(result.status, "cancel");
                        continue;
                    }
                }
                if (["expired", "replaced", "during", "cancel", "mode-changed"].includes(session)) {
                    assert.equal(result.status, "cancel");
                    continue;
                }
                assert.ok(clicked);
                assert.equal(result.status, "success");
                assert.deepEqual(prompts, locked ? [true, false] : [false]);
                assert.equal(
                    fromBase64Url(result.credential.authenticatorData)[32],
                    verification === "required" || (sessionMode && verification === "preferred") ? 0x1d : 0x19
                );
            }
        } finally {
            if (previous === undefined) delete process.env.PL_EXTENSION_BROWSER;
            else process.env.PL_EXTENSION_BROWSER = previous;
        }
    });

    test("conditional sign-in rechecks the exact RP, selected account, vault access and unlock after sync", async () => {
        const { passkey } = await generatePasskey({ rpId: "login.example", userHandle: "AQ", userName: "user" });
        const vault = Object.assign(new Vault(), { id: "vault" });
        vault.items.update(new VaultItem({ id: "item", name: "Login", passkeys: [passkey] }));
        let unlock = "first";
        let sync = () => {};
        const app = {
            vaults: [vault],
            account: { id: "account", locked: false, mainVault: { id: "vault" }, passkeyLastUsed: new Map() },
            syncVault: async () => {
                sync();
                return vault;
            },
        } as unknown as App;
        const provider = new PasskeyProvider(
            {} as any,
            app,
            (fn) => fn(),
            async () => unlock
        );
        const origin = "https://login.example";
        const request = { operation: "get" as const, challenge: "AQID", allowCredentials: [], rpId: "login.example" };
        const [choice] = provider.conditionalChoices(origin, request);
        assert.equal(choice.name, "user");
        assert.deepEqual(provider.conditionalChoices("https://sub.login.example", request), []);
        assert.deepEqual(provider.conditionalChoices(origin, { ...request, allowCredentials: ["BA"] }), []);
        const sign = () => provider.approveConditional(origin, request, choice.key, "first", () => true, choice);
        for (const stale of [
            { ...choice, updated: choice.updated + 1 },
            { ...choice, name: "different" },
        ]) {
            assert.equal(
                await provider.approveConditional(origin, request, choice.key, "first", () => true, stale),
                undefined
            );
        }
        assert.equal((await sign())?.assertion.id, passkey.credentialId);
        sync = () => {
            unlock = "second";
        };
        assert.equal(await sign(), undefined);
        unlock = "first";
        sync = () => {
            app.vaults.splice(0);
        };
        assert.equal(await sign(), undefined);
    });

    test("matches credentials individually within a single item and respects RP and credential filters", () => {
        const rpId = "example.test";
        const item = new VaultItem({
            id: "one",
            passkeys: ["a", "b", "c"].map(
                (credentialId) => new Passkey({ credentialId, rpId: credentialId === "c" ? "other.test" : rpId })
            ),
        });
        const request = { operation: "get" as const, allowCredentials: [], challenge: "test" };
        assert.deepEqual(
            matchingPasskeys([item], rpId, request).map((m) => m.passkey.credentialId),
            ["a", "b"]
        );
        assert.deepEqual(
            matchingPasskeys([item], rpId, { ...request, allowCredentials: ["b", "c"] }).map(
                (m) => m.passkey.credentialId
            ),
            ["b"]
        );
        item.passkeys.reverse();
        assert.deepEqual(
            matchingPasskeys([item], rpId, { ...request, allowCredentials: ["a", "b"] }).map(
                (m) => m.passkey.credentialId
            ),
            ["b", "a"]
        );
        const create = {
            operation: "create" as const,
            challenge: "test",
            excludeCredentials: ["b"],
            userHandle: "id",
            userName: "user",
            credProps: false,
        };
        assert.equal(matchingPasskeys([item], rpId, create)[0].passkey.credentialId, "b");
        assert.equal(matchingPasskeys([item], rpId, { ...create, excludeCredentials: [] }).length, 0);
    });

    test("accepts an optional bounded website display name for new items", () => {
        const request = {
            operation: "create",
            challenge: "AQID",
            excludeCredentials: [],
            userHandle: "AQ",
            userName: "user",
            credProps: false,
        };
        assert.ok(isPasskeyRequest(request));
        assert.ok(isPasskeyRequest({ ...request, rpName: "Example Store", userDisplayName: "Alex" }));
        assert.ok(!isPasskeyRequest({ ...request, userDisplayName: "a".repeat(257) }));
        assert.ok(!isPasskeyRequest({ ...request, userDisplayName: 123 }));
        assert.ok(!isPasskeyRequest({ ...request, rpName: 123 }));
        assert.ok(!isPasskeyRequest({ ...request, rpName: "a".repeat(257) }));
    });

    test("allows read-only shared passkeys for sign-in and restricts registration to writable vaults", () => {
        const account = Object.assign(new Account(), {
            email: "test@example.test",
            privateKey: new Uint8Array(),
            mainVault: { id: "private" },
        });
        const org = Object.assign(new Org(), { id: "org", name: "Team" });
        const member = new OrgMember({ email: account.email, status: OrgMemberStatus.Active });
        org.members.push(member);
        member.vaults.push({ id: "read", readonly: true }, { id: "write", readonly: false });
        const vaults = ["read", "write", "hidden", "private"].map((id) =>
            Object.assign(new Vault(), { id, org: id === "private" ? undefined : org.info })
        );
        const app = new App({
            send: async () => {
                throw new Error("Unexpected request");
            },
        });
        app.setState({ account, orgs: [org], vaults });
        assert.deepEqual(
            credentialVaults(app).map((v) => v.id),
            ["private", "read", "write"]
        );
        assert.deepEqual(
            credentialVaults(app, true).map((v) => v.id),
            ["private", "write"]
        );
        member.status = OrgMemberStatus.Suspended;
        assert.deepEqual(
            credentialVaults(app).map((v) => v.id),
            ["private"]
        );
    });

    test("suggests matching items without including password values", () => {
        const match = new VaultItem({
            id: "match",
            name: "Z",
            fields: [
                new Field({ type: FieldType.Url, value: "https://example.test/path" }),
                new Field({ type: FieldType.Username, value: "user" }),
                new Field({ type: FieldType.Password, value: "secret" }),
            ],
        });
        const other = new VaultItem({
            id: "other",
            name: "A",
            icon: "login",
            fields: [
                new Field({ type: FieldType.Username, value: "different" }),
                new Field({ type: FieldType.Url, value: "other.test" }),
                new Field({ type: FieldType.Username, value: "user" }),
                new Field({ type: FieldType.Url, value: "EXAMPLE.test/login" }),
            ],
        });
        const usernameOnly = new VaultItem({ fields: [match.fields[1], other.fields[1]] });
        const siteOnly = new VaultItem({ fields: [match.fields[0], other.fields[0]] });
        const passkeyOnly = new VaultItem({ passkeys: [new Passkey({ rpId: "example.test", userName: "user" })] });
        const items = [match, siteOnly, usernameOnly, passkeyOnly, other];
        const choices = registrationItems(items, "example.test", "user");
        assert.deepEqual(choices, [
            { id: "other", name: "A", description: "user", icon: "login" },
            { id: "match", name: "Z", description: "user", icon: "web" },
        ]);
        assert.deepEqual(registrationItems(items, "example.test", "User"), []);
        assert.deepEqual(registrationItems(items, "login.example.test", "user"), []);
        assert.ok(!JSON.stringify(choices).includes("secret"));
    });

    test("checks encoded request sizes and restricts signing to the browser-reported host", () => {
        assert.equal(relyingParty("https://login.example.test", "login.example.test"), "login.example.test");
        assert.equal(relyingParty("https://login.example.test", "example.test"), null);
        assert.equal(relyingParty("https://example.test.attacker.test", "example.test"), null);
        assert.equal(relyingParty("http://example.test"), null);
        assert.equal(relyingParty("http://localhost:8492", "localhost"), "localhost");

        const request = { operation: "get", challenge: "AQID", allowCredentials: [] };
        assert.equal(isPasskeyRequest(request), true);
        assert.equal(isPasskeyRequest({ ...request, challenge: "AQID=" }), false);
        assert.equal(isPasskeyRequest({ ...request, allowCredentials: Array(65).fill("AQID") }), false);
    });
});
