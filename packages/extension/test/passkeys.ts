import { strict as assert } from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { decodeCBOR } from "@levischuck/tiny-cbor";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { Passkey } from "@padloc/core/src/passkey";
import { StubPlatform, getPlatform, setPlatform } from "@padloc/core/src/platform";
import { Account, UnlockedAccount } from "@padloc/core/src/account";
import { AuthInfo } from "@padloc/core/src/api";
import { Provisioning, OrgProvisioning } from "@padloc/core/src/provisioning";
import { App } from "@padloc/core/src/app";
import { Org, OrgMember, OrgMemberStatus } from "@padloc/core/src/org";
import { Vault } from "@padloc/core/src/vault";
import { passkeyVaults, matchingPasskeys, registrationItems } from "../src/passkeys/items";
import { suite, test } from "mocha";
import { createPasskey, usePasskey } from "../src/passkeys/credential";
import { fromBase64Url, isPasskeyRequest, passkeyOrigin, relyingParty, toBase64Url } from "../src/passkeys/protocol";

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

    test("a member can still sign with an encrypted shared credential after a downgrade", async function () {
        this.timeout(15000);
        const origin = "https://site.example.test";
        const rpId = "site.example.test";
        const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
        const userHandle = toBase64Url(new Uint8Array([4, 5, 6]));
        const { passkey, credential } = await createPasskey(
            {
                operation: "create",
                rpId,
                challenge,
                userHandle,
                userName: "Fixture",
                excludeCredentials: [],
                credProps: true,
            },
            origin,
            rpId,
            true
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
            const org = Object.assign(new Org(), { id: "team" });
            const member = new OrgMember({ email: reader.email, status: OrgMemberStatus.Active });
            member.vaults.push({ id: "shared", readonly: false });
            org.members.push(member);
            const shared = Object.assign(new Vault(), { id: "shared", org: org.info });
            await shared.updateAccessors([owner, reader]);
            shared.items.update(new VaultItem({ id: "login", passkeys: [passkey] }));
            await shared.commit();
            const downloaded = new Vault().fromJSON(shared.toJSON());
            await downloaded.unlock(reader as UnlockedAccount);
            const app = new App({
                send: async () => {
                    throw new Error("Unexpected request");
                },
            });
            const plan = new OrgProvisioning({ orgId: org.id });
            const provisioning = new Provisioning({ orgs: [plan] });
            app.setState({
                account: reader,
                orgs: [org],
                vaults: [downloaded],
                authInfo: new AuthInfo({ provisioning }),
            });
            assert.equal(passkeyVaults(app, true).length, 1);
            provisioning.account.features.passkeys.disabled = true;
            plan.features.passkeys.disabled = true;
            assert.equal(passkeyVaults(app, true).length, 0);
            stored = matchingPasskeys(passkeyVaults(app)[0].items, rpId, {
                operation: "get",
                challenge,
                allowCredentials: [credential.id],
            })[0].passkey;
        } finally {
            setPlatform(previous);
        }
        const assertion = await usePasskey(
            { operation: "get", rpId, challenge, allowCredentials: [] },
            origin,
            stored,
            false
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
        assert.ok(isPasskeyRequest({ ...request, rpName: "Example Store" }));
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
            passkeyVaults(app).map((v) => v.id),
            ["private", "read", "write"]
        );
        assert.deepEqual(
            passkeyVaults(app, true).map((v) => v.id),
            ["private", "write"]
        );
        const provisioning = new Provisioning({ orgs: [new OrgProvisioning({ orgId: org.id })] });
        app.setState({ authInfo: new AuthInfo({ provisioning }) });
        provisioning.account.features.passkeys.disabled = true;
        assert.deepEqual(
            passkeyVaults(app, true).map((v) => v.id),
            ["write"]
        );
        provisioning.orgs[0].features.passkeys.disabled = true;
        assert.deepEqual(passkeyVaults(app, true), []);
        assert.deepEqual(
            passkeyVaults(app).map((v) => v.id),
            ["private", "read", "write"]
        );
        member.status = OrgMemberStatus.Suspended;
        assert.deepEqual(
            passkeyVaults(app).map((v) => v.id),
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
