import type { VerificationMessage } from "./verification-protocol";
export const pageChannel = "padloc-passkey-page";
export const extensionChannel = "padloc-passkey-extension";
export const ceremonyPort = "padloc-passkey-ceremony";
export const activatedCeremonyPort = "padloc-passkey-activated-ceremony";
export const approvalPortPrefix = "padloc-passkey-approval:";
export const approvalPopupParam = "passkey";
export const ceremonyTimeout = 90_000;

export function approvalPopupPath(token: string): string {
    return `popup.html?${approvalPopupParam}=${token}`;
}

type UserVerification = "required" | "preferred" | "discouraged";

interface RequestOptions {
    challenge: string;
    rpId?: string;
    userVerification?: UserVerification;
}

export type PasskeyRequest =
    | (RequestOptions & {
          operation: "create";
          rpName?: string;
          userHandle: string;
          userName: string;
          userDisplayName?: string;
          excludeCredentials: string[];
          credProps: boolean;
      })
    | (RequestOptions & { operation: "get"; allowCredentials: string[] });

export type AssertionRequest = Extract<PasskeyRequest, { operation: "get" }>;

export interface CredentialResponse {
    id: string;
    clientDataJSON: string;
    authenticatorData: string;
}

export interface RegistrationResponse extends CredentialResponse {
    attestationObject: string;
    publicKey: string;
    credProps: boolean;
}

export interface AssertionResponse extends CredentialResponse {
    signature: string;
    userHandle: string;
}

export type CeremonyResult =
    | { status: "native" | "cancel" }
    | { status: "duplicate" }
    | { status: "success"; credential: RegistrationResponse | AssertionResponse };

export interface ApprovalDetails {
    operation: PasskeyRequest["operation"];
    origin: string;
    locked: boolean;
    promptForUnlock?: boolean;
    verifyBeforeSignIn?: boolean;
    itemName?: string;
    vaults?: { value: string; label: string; shared: boolean }[];
    userName?: string;
    favicon?: string;
    choices: { shared?: boolean; icon?: string; id: string; name: string; description?: string; created?: number }[];
}

export interface SavedItem {
    icon: string;
    id: string;
    name: string;
}

export type ApprovalMessage =
    | { verified: true }
    | VerificationMessage
    | { focusToken: string }
    | ApprovalDetails
    | { error: true; verifyBeforeSignIn?: boolean }
    | { savedItem: SavedItem };

export function toBase64Url(data: BufferSource): string {
    const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
}

export function fromBase64Url(value: string): Uint8Array {
    return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
}

function isEncodedBytes(value: unknown, min: number, max: number): value is string {
    if (typeof value !== "string" || value.length > Math.ceil((max * 4) / 3) || !/^[A-Za-z\d_-]+$/.test(value)) {
        return false;
    }
    try {
        const bytes = fromBase64Url(value);
        return bytes.length >= min && bytes.length <= max && toBase64Url(bytes) === value;
    } catch {
        return false;
    }
}

function isCredentialIds(value: unknown): value is string[] {
    return Array.isArray(value) && value.length <= 64 && value.every((id) => isEncodedBytes(id, 1, 1023));
}

export function isPasskeyRequest(message: unknown): message is PasskeyRequest {
    if (typeof message !== "object" || !message) return false;
    const request = message as Record<string, unknown>;
    if (
        !isEncodedBytes(request.challenge, 1, 1024) ||
        (request.rpId !== undefined && (typeof request.rpId !== "string" || request.rpId.length > 253)) ||
        (request.userVerification !== undefined &&
            !["required", "preferred", "discouraged"].includes(request.userVerification as string))
    ) {
        return false;
    }
    if (request.operation === "create") {
        return (
            (request.rpName === undefined || (typeof request.rpName === "string" && request.rpName.length <= 256)) &&
            (request.userDisplayName === undefined ||
                (typeof request.userDisplayName === "string" && request.userDisplayName.length <= 256)) &&
            isEncodedBytes(request.userHandle, 1, 64) &&
            typeof request.userName === "string" &&
            request.userName.length > 0 &&
            request.userName.length <= 256 &&
            typeof request.credProps === "boolean" &&
            isCredentialIds(request.excludeCredentials)
        );
    }
    return request.operation === "get" && isCredentialIds(request.allowCredentials);
}

// Only the local Chromium experiment serves a WebAuthn demo over loopback.
export function passkeyDemoOrigin(url: string) {
    const origin = "http://localhost:3219";
    if (process.env.PL_EXTENSION_INLINE_PICKER === "1" && (url === origin || url === origin + "/")) return origin;
}

export function relyingParty(origin: string | undefined, rpId?: string): string | null {
    if (!origin) return null;
    try {
        const url = new URL(origin);
        const local = url.protocol === "http:" && url.hostname === "localhost";
        if (url.origin !== origin || (url.protocol !== "https:" && !local)) return null;
        // This prototype intentionally supports exact hosts. A site that scopes
        // a passkey to a parent domain must use the browser's own provider.
        return !rpId || rpId.toLowerCase() === url.hostname ? url.hostname : null;
    } catch {
        return null;
    }
}

interface PasskeySender {
    origin?: string;
    url?: string;
    documentLifecycle?: string;
}

// Firefox and Safari omit documentLifecycle. Bind the port to its browser-reported URL
// and origin. The isolated bridge disconnects on pagehide, including bfcache.
export function passkeyOrigin(sender: PasskeySender | undefined, target: string | undefined) {
    if (!sender?.origin || sender.origin === "null") return;
    if (target === "chromium") return sender.documentLifecycle === "active" ? sender.origin : undefined;
    if ((target !== "firefox" && target !== "safari") || !sender.url) return;
    if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== "active") return;
    try {
        if (new URL(sender.url).origin === sender.origin) return sender.origin;
    } catch {
        return;
    }
}
