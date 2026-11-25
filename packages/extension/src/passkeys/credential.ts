import { CBORType, encodeCBOR } from "@levischuck/tiny-cbor";
import { Passkey } from "@padloc/core/src/passkey";
import { AssertionResponse, fromBase64Url, PasskeyRequest, RegistrationResponse, toBase64Url } from "./protocol";

const encoder = new TextEncoder();
const es256 = { name: "ECDSA", namedCurve: "P-256" };

function concat(...parts: Uint8Array[]): Uint8Array {
    const data = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        data.set(part, offset);
        offset += part.length;
    }
    return data;
}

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

async function authenticatorData(rpId: string, verified: boolean, attested?: Uint8Array): Promise<Uint8Array> {
    const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId)));
    // The passkey is synced. Use a zero signature counter across replicas.
    const flags = 0x01 | 0x08 | 0x10 | (verified ? 0x04 : 0) | (attested ? 0x40 : 0);
    return concat(rpIdHash, new Uint8Array([flags, 0, 0, 0, 0]), attested ?? new Uint8Array());
}

function derInteger(bytes: Uint8Array): Uint8Array {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const value = bytes.subarray(start);
    const positive = value[0] & 0x80 ? concat(new Uint8Array([0]), value) : value;
    return concat(new Uint8Array([0x02, positive.length]), positive);
}

function derSignature(signature: ArrayBuffer): Uint8Array {
    const bytes = new Uint8Array(signature);
    const values = concat(derInteger(bytes.subarray(0, 32)), derInteger(bytes.subarray(32)));
    return concat(new Uint8Array([0x30, values.length]), values);
}

export async function createPasskey(
    request: Extract<PasskeyRequest, { operation: "create" }>,
    origin: string,
    rpId: string,
    verified: boolean
): Promise<{ passkey: Passkey; credential: RegistrationResponse }> {
    const keys = await crypto.subtle.generateKey(es256, true, ["sign", "verify"]);
    const [point, spki, pkcs8] = await Promise.all([
        crypto.subtle.exportKey("raw", keys.publicKey),
        crypto.subtle.exportKey("spki", keys.publicKey),
        crypto.subtle.exportKey("pkcs8", keys.privateKey),
    ]);
    const coordinates = new Uint8Array(point);
    const coseKey = encodeCBOR(
        new Map<number, number | Uint8Array>([
            [1, 2],
            [3, -7],
            [-1, 1],
            [-2, coordinates.slice(1, 33)],
            [-3, coordinates.slice(33)],
        ])
    );
    const id = crypto.getRandomValues(new Uint8Array(32));
    const attested = concat(new Uint8Array(16), new Uint8Array([0, id.length]), id, coseKey);
    const authData = await authenticatorData(rpId, verified, attested);
    const attestation = encodeCBOR(
        new Map<string, CBORType>([
            ["fmt", "none"],
            ["attStmt", new Map()],
            ["authData", authData],
        ])
    );
    const passkey = new Passkey({
        credentialId: toBase64Url(id),
        rpId,
        userHandle: request.userHandle,
        userName: request.userName,
        privateKey: toBase64Url(pkcs8),
    });
    return {
        passkey,
        credential: {
            id: passkey.credentialId,
            clientDataJSON: toBase64Url(clientData(request, origin)),
            authenticatorData: toBase64Url(authData),
            attestationObject: toBase64Url(attestation),
            publicKey: toBase64Url(spki),
            credProps: request.credProps,
        },
    };
}

export async function usePasskey(
    request: Extract<PasskeyRequest, { operation: "get" }>,
    origin: string,
    passkey: Passkey,
    verified: boolean
): Promise<AssertionResponse> {
    const json = clientData(request, origin);
    const [key, authData, hash] = await Promise.all([
        crypto.subtle.importKey("pkcs8", fromBase64Url(passkey.privateKey), es256, false, ["sign"]),
        authenticatorData(passkey.rpId, verified),
        crypto.subtle.digest("SHA-256", json),
    ]);
    const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        concat(authData, new Uint8Array(hash))
    );
    return {
        id: passkey.credentialId,
        clientDataJSON: toBase64Url(json),
        authenticatorData: toBase64Url(authData),
        signature: toBase64Url(derSignature(signature)),
        userHandle: passkey.userHandle,
    };
}
