import { CBORType, encodeCBOR } from "@levischuck/tiny-cbor";
import { Passkey } from "../passkey";
import { bytesToBase64, base64ToBytes } from "../encoding";

export interface AuthenticatorState {
    userVerified: boolean;
    backedUp: boolean;
}

export interface AssertionRequest extends AuthenticatorState {
    /** Validated by the calling platform before selecting a credential. */
    rpId: string;
    clientDataHash: Uint8Array;
}

export interface RegistrationRequest {
    rpId: string;
    rpName?: string;
    userHandle: string;
    userName: string;
    userDisplayName?: string;
}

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

async function authenticatorData(
    rpId: string,
    { userVerified, backedUp }: AuthenticatorState,
    attested?: Uint8Array
): Promise<Uint8Array> {
    const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(rpId)));
    // Padloc credentials are always backup eligible. Only report backup after sync.
    // Use a zero signature counter across replicas.
    const flags = 0x01 | 0x08 | (backedUp ? 0x10 : 0) | (userVerified ? 0x04 : 0) | (attested ? 0x40 : 0);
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

/** Generate a discoverable credential. Keep the private key in the encrypted vault. */
export async function generatePasskey(request: RegistrationRequest) {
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
    const passkey = new Passkey({
        credentialId: bytesToBase64(id),
        rpId: request.rpId,
        rpName: request.rpName ?? "",
        userDisplayName: request.userDisplayName ?? "",
        userHandle: request.userHandle,
        userName: request.userName,
        privateKey: bytesToBase64(new Uint8Array(pkcs8)),
    });
    return { passkey, publicKey: new Uint8Array(spki), coseKey };
}

/** None attestation does not sign client data. Set backup state after persistence. */
export async function registrationData(passkey: Passkey, coseKey: Uint8Array, state: AuthenticatorState) {
    const { rpId } = passkey;
    const id = base64ToBytes(passkey.credentialId);
    const attested = concat(new Uint8Array(16), new Uint8Array([0, id.length]), id, coseKey);
    const authData = await authenticatorData(rpId, state, attested);
    const attestation = encodeCBOR(
        new Map<string, CBORType>([
            ["fmt", "none"],
            ["attStmt", new Map()],
            ["authData", authData],
        ])
    );
    return { authenticatorData: authData, attestationObject: attestation };
}

/** The platform owns client data. Sign its SHA-256 digest exactly as supplied. */
export async function signAssertion(passkey: Passkey, request: AssertionRequest) {
    if (
        !request.rpId ||
        request.rpId !== passkey.rpId ||
        passkey.algorithm !== -7 ||
        request.clientDataHash.byteLength !== 32
    ) {
        throw new Error("Invalid passkey assertion request");
    }
    const hash = new Uint8Array(request.clientDataHash);
    const [key, authData] = await Promise.all([
        crypto.subtle.importKey("pkcs8", base64ToBytes(passkey.privateKey), es256, false, ["sign"]),
        authenticatorData(passkey.rpId, request),
    ]);
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, concat(authData, hash));
    return {
        authenticatorData: authData,
        signature: derSignature(signature),
        userHandle: base64ToBytes(passkey.userHandle),
    };
}
