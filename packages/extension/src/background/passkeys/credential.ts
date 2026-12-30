import { Passkey } from "@padloc/core/src/passkey";
import {
    AuthenticatorState,
    generatePasskey,
    registrationData,
    signAssertion,
} from "@padloc/core/src/passkeys/authenticator";
import { AssertionResponse, PasskeyRequest, RegistrationResponse, toBase64Url } from "../../lib/passkeys/protocol";

const encoder = new TextEncoder();

function clientData(request: PasskeyRequest, origin: string): Uint8Array {
    return encoder.encode(
        JSON.stringify({
            type: request.operation === "create" ? "webauthn.create" : "webauthn.get",
            challenge: request.challenge,
            origin,
            crossOrigin: false,
        })
    );
}

export async function createPasskey(
    request: Extract<PasskeyRequest, { operation: "create" }>,
    origin: string,
    rpId: string,
    userVerified: boolean,
    persist: (passkey: Passkey) => Promise<void>
): Promise<RegistrationResponse> {
    const { passkey, publicKey, coseKey } = await generatePasskey({ ...request, rpId });
    await persist(passkey);
    const registration = await registrationData(passkey, coseKey, { userVerified, backedUp: true });
    return {
        id: passkey.credentialId,
        clientDataJSON: toBase64Url(clientData(request, origin)),
        authenticatorData: toBase64Url(registration.authenticatorData),
        attestationObject: toBase64Url(registration.attestationObject),
        publicKey: toBase64Url(publicKey),
        credProps: request.credProps,
    };
}

export async function usePasskey(
    request: Extract<PasskeyRequest, { operation: "get" }>,
    origin: string,
    passkey: Passkey,
    state: AuthenticatorState
): Promise<AssertionResponse> {
    const json = clientData(request, origin);
    const assertion = await signAssertion(passkey, {
        ...state,
        rpId: new URL(origin).hostname,
        clientDataHash: new Uint8Array(await crypto.subtle.digest("SHA-256", json)),
    });
    return {
        id: passkey.credentialId,
        clientDataJSON: toBase64Url(json),
        authenticatorData: toBase64Url(assertion.authenticatorData),
        signature: toBase64Url(assertion.signature),
        userHandle: toBase64Url(assertion.userHandle),
    };
}
