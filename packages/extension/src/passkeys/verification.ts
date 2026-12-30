import type { Account } from "@padloc/core/src/account";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { base64ToBytes, bytesToBase64, stringToBytes } from "@padloc/core/src/encoding";
import {
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    AuthenticationResponseJSON,
    RegistrationResponseJSON,
} from "@simplewebauthn/server";

// This comparison never unlocks the live app, renews the session, or contacts the server.
export async function checkPassword(account: Account, password: string) {
    if (!password || account.locked || !account.masterKey) return false;
    const provider = getCryptoProvider();
    const key = await provider.deriveKey(stringToBytes(password), account.keyParams);
    try {
        return !!account.masterKey && (await provider.timingSafeEqual(key, account.masterKey));
    } finally {
        key.fill(0);
    }
}

export interface PlatformCredential {
    id: string;
    publicKey: string;
    rpId: string;
}

export interface Challenge {
    expectedOrigin: string;
    expectedRPID: string;
    expectedChallenge: string;
}

export async function registerLocal(
    challenge: Challenge,
    response: RegistrationResponseJSON
): Promise<PlatformCredential> {
    const result = await verifyRegistrationResponse({ ...challenge, response, requireUserVerification: true });
    if (!result.verified || !result.registrationInfo.userVerified || response.authenticatorAttachment !== "platform")
        throw new Error();
    const { id, publicKey } = result.registrationInfo.credential;
    if (response.id !== id) throw new Error();
    return { id, publicKey: bytesToBase64(publicKey), rpId: challenge.expectedRPID };
}

export async function checkDevice(
    challenge: Challenge,
    device: PlatformCredential,
    response: AuthenticationResponseJSON
) {
    if (device.rpId !== challenge.expectedRPID || device.id !== response.id) return false;
    const result = await verifyAuthenticationResponse({
        ...challenge,
        response,
        requireUserVerification: true,
        // Synced credentials may have no counter. Each challenge is random and single-use.
        credential: { id: device.id, publicKey: base64ToBytes(device.publicKey), counter: 0 },
    });
    return result.verified && result.authenticationInfo.userVerified;
}
