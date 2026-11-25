import { strict as assert } from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { decodeCBOR } from "@levischuck/tiny-cbor";
import { suite, test } from "mocha";
import { createPasskey, usePasskey } from "../src/passkeys/credential";
import { fromBase64Url, isPasskeyRequest, relyingParty, toBase64Url } from "../src/passkeys/protocol";

suite("Chrome passkey credentials", () => {
    test("produces a discoverable ES256 credential and a verifiable assertion after serialization", async () => {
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

        const stored = passkey.clone();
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
