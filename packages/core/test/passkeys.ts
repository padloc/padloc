import { strict as assert } from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { suite, test } from "mocha";
import { Passkey } from "../src/passkey";
import { generatePasskey, registrationData, signAssertion } from "../src/passkeys/authenticator";

const rpId = "example.test";
const user = { rpId, userHandle: "AQID", userName: "alex" };

suite("Passkey authenticator", () => {
    test("signs a platform-provided client data hash without reconstructing the JSON", async () => {
        const { passkey, publicKey, coseKey } = await generatePasskey(user);
        const state = { userVerified: true, backedUp: false };
        const registration = await registrationData(passkey, coseKey, state);
        assert.equal(registration.authenticatorData[32], 0x4d);
        const clientDataHash = createHash("sha256")
            .update('{"challenge":"AA","type":"webauthn.get","origin":"https://example.test"}')
            .digest();
        const result = await signAssertion(passkey, { rpId, clientDataHash, ...state });
        assert.equal(result.authenticatorData[32], 0x0d);
        assert.deepEqual(result.userHandle, new Uint8Array([1, 2, 3]));
        const key = createPublicKey({ key: Buffer.from(publicKey), format: "der", type: "spki" });
        assert.ok(verify("sha256", Buffer.concat([result.authenticatorData, clientDataHash]), key, result.signature));
    });

    test("defaults existing keys to ES256 and rejects mismatched assertion inputs", async () => {
        const { passkey } = await generatePasskey(user);
        const raw = passkey.toRaw();
        delete raw.algorithm;
        const restored = new Passkey().fromRaw(raw);
        assert.equal(restored.algorithm, -7);
        const request = { rpId, clientDataHash: new Uint8Array(32), userVerified: false, backedUp: true };
        assert.equal((await signAssertion(restored, request)).authenticatorData[32], 0x19);
        await assert.rejects(signAssertion(restored, { ...request, rpId: "other.test" }));
        await assert.rejects(signAssertion(restored, { ...request, clientDataHash: new Uint8Array(31) }));
        restored.algorithm = -8;
        await assert.rejects(signAssertion(restored, request));
    });
});
