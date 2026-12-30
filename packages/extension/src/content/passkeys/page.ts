import { testSite } from "../../lib/autofill/test-site";
import {
    AssertionResponse,
    CeremonyResult,
    ceremonyTimeout,
    extensionChannel,
    fromBase64Url,
    isPasskeyRequest,
    pageChannel,
    PasskeyRequest,
    RegistrationResponse,
    relyingParty,
    toBase64Url,
} from "../../lib/passkeys/protocol";

function hasUnsupportedExtensions(extensions?: AuthenticationExtensionsClientInputs, allowCredProps = false): boolean {
    // Chrome's JSON parser adds default false flags even when the site did not
    // request the corresponding extension.
    return Object.entries(extensions ?? {}).some(
        ([name, value]) => !!value && !(allowCredProps && name === "credProps")
    );
}

function registrationRequest(options?: CredentialCreationOptions): PasskeyRequest | null {
    const key = options?.publicKey;
    if (
        !key ||
        (key.attestation && key.attestation !== "none") ||
        key.authenticatorSelection?.authenticatorAttachment === "cross-platform" ||
        (key.authenticatorSelection?.residentKey === "discouraged" &&
            !key.authenticatorSelection?.requireResidentKey) ||
        !key.pubKeyCredParams.some(({ type, alg }) => type === "public-key" && alg === -7) ||
        hasUnsupportedExtensions(key.extensions, true)
    ) {
        return null;
    }

    const extensions = key.extensions as (AuthenticationExtensionsClientInputs & { credProps?: boolean }) | undefined;
    return {
        operation: "create",
        rpId: key.rp.id,
        rpName: key.rp.name?.trim().slice(0, 256),
        challenge: toBase64Url(key.challenge),
        userHandle: toBase64Url(key.user.id),
        userName: key.user.name,
        userDisplayName: key.user.displayName?.trim().slice(0, 256),
        userVerification: key.authenticatorSelection?.userVerification,
        excludeCredentials: (key.excludeCredentials ?? []).map(({ id }) => toBase64Url(id)),
        credProps: extensions?.credProps === true,
    };
}

function assertionRequest(options?: CredentialRequestOptions): PasskeyRequest | null {
    const key = options?.publicKey;
    if (
        !key ||
        (options?.mediation &&
            options.mediation !== "optional" &&
            options.mediation !== "required" &&
            options.mediation !== "conditional") ||
        hasUnsupportedExtensions(key.extensions)
    ) {
        return null;
    }

    return {
        operation: "get",
        rpId: key.rpId,
        challenge: toBase64Url(key.challenge),
        userVerification: key.userVerification,
        allowCredentials: (key.allowCredentials ?? []).map(({ id }) => toBase64Url(id)),
    };
}

function makeCredential(value: RegistrationResponse | AssertionResponse): PublicKeyCredential {
    const decode = (bytes: string) => fromBase64Url(bytes).buffer;
    const registration = "attestationObject" in value;
    const transports = ["internal"];
    const extensions = registration && value.credProps ? { credProps: { rk: true } } : {};
    const response = Object.create(
        registration ? AuthenticatorAttestationResponse.prototype : AuthenticatorAssertionResponse.prototype
    );
    const responseProperties = registration
        ? {
              attestationObject: decode(value.attestationObject),
              getAuthenticatorData: () => decode(value.authenticatorData),
              getPublicKey: () => decode(value.publicKey),
              getPublicKeyAlgorithm: () => -7,
              getTransports: () => [...transports],
          }
        : {
              authenticatorData: decode(value.authenticatorData),
              signature: decode(value.signature),
              userHandle: decode(value.userHandle),
          };
    defineProperties(response, { clientDataJSON: decode(value.clientDataJSON), ...responseProperties });

    return defineProperties(Object.create(PublicKeyCredential.prototype), {
        id: value.id,
        rawId: decode(value.id),
        type: "public-key",
        authenticatorAttachment: "platform",
        response,
        getClientExtensionResults: () => extensions,
        toJSON: () => ({
            id: value.id,
            rawId: value.id,
            type: "public-key",
            authenticatorAttachment: "platform",
            clientExtensionResults: extensions,
            response: registration
                ? {
                      clientDataJSON: value.clientDataJSON,
                      attestationObject: value.attestationObject,
                      authenticatorData: value.authenticatorData,
                      publicKey: value.publicKey,
                      publicKeyAlgorithm: -7,
                      transports,
                  }
                : {
                      clientDataJSON: value.clientDataJSON,
                      authenticatorData: value.authenticatorData,
                      signature: value.signature,
                      userHandle: value.userHandle,
                  },
        }),
    });
}

function defineProperties<T extends object>(target: T, properties: Record<string, unknown>): T {
    for (const [name, value] of Object.entries(properties)) {
        Object.defineProperty(target, name, { value, configurable: true });
    }
    return target;
}

function askExtension(
    request: PasskeyRequest,
    signal: AbortSignal | undefined,
    timeout: number | undefined,
    conditional = false
): Promise<CeremonyResult> {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const id = crypto.randomUUID();
        const targetOrigin = location.origin;
        const cleanup = () => {
            window.removeEventListener("message", onMessage);
            signal?.removeEventListener("abort", abort);
            clearTimeout(timer);
        };
        const cancel = () => window.postMessage({ channel: pageChannel, id, type: "cancel" }, targetOrigin);
        const abort = () => {
            cleanup();
            cancel();
            reject(signal?.reason ?? new DOMException("Passkey request aborted.", "AbortError"));
        };
        const onMessage = (event: MessageEvent) => {
            if (
                event.source !== window ||
                event.origin !== targetOrigin ||
                event.data?.channel !== extensionChannel ||
                event.data.id !== id
            ) {
                return;
            }
            cleanup();
            resolve(event.data.result);
        };
        const timer = conditional
            ? undefined
            : window.setTimeout(() => {
                  cleanup();
                  cancel();
                  reject(new DOMException("Passkey request timed out.", "NotAllowedError"));
              }, Math.min(timeout || ceremonyTimeout, ceremonyTimeout));
        window.addEventListener("message", onMessage);
        signal?.addEventListener("abort", abort, { once: true });
        window.postMessage(
            { channel: pageChannel, id, type: conditional ? "conditional" : "request", request },
            targetOrigin
        );
    });
}

// Keep the browser's own conditional UI running. A Padloc miss or bridge
// failure must never resolve the site's promise ahead of a native credential.
async function conditionalGet(
    options: CredentialRequestOptions,
    native: (options: CredentialRequestOptions) => Promise<Credential | null>
) {
    let request: PasskeyRequest | null;
    try {
        request = assertionRequest(options);
    } catch {
        return native(options);
    }
    if (
        !request ||
        !isPasskeyRequest(request) ||
        !relyingParty(location.origin, request.rpId) ||
        (location.protocol !== "https:" && !testSite(location.origin))
    )
        return native(options);
    options.signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
        const browserResult = native({
            ...options,
            publicKey: options.publicKey,
            mediation: "conditional",
            signal: controller.signal,
        });
        const padloc = askExtension(request, controller.signal, undefined, true).then(
            (result) => {
                if (result.status !== "success" || !("signature" in result.credential)) return browserResult;
                controller.signal.throwIfAborted();
                return makeCredential(result.credential);
            },
            () => browserResult
        );
        return await Promise.race([browserResult, padloc]);
    } finally {
        options.signal?.removeEventListener("abort", abort);
        controller.abort();
    }
}

async function handleRequest(
    parse: () => PasskeyRequest | null,
    native: () => Promise<Credential | null>,
    signal?: AbortSignal,
    timeout?: number
): Promise<Credential | null> {
    let request: PasskeyRequest | null;
    try {
        request = parse();
    } catch {
        return native();
    }
    if (!request || !isPasskeyRequest(request) || !relyingParty(location.origin, request.rpId)) return native();

    const result = await askExtension(request, signal, timeout);
    switch (result.status) {
        case "native":
            return native();
        case "success":
            return makeCredential(result.credential);
        case "duplicate":
            throw new DOMException("This passkey already exists in Padloc.", "InvalidStateError");
        case "cancel":
            throw new DOMException("The Padloc passkey request was canceled.", "NotAllowedError");
    }
}

if (
    window === window.top &&
    relyingParty(location.origin) &&
    navigator.credentials &&
    typeof PublicKeyCredential !== "undefined"
) {
    const credentials = navigator.credentials;
    // WebKit can collect the JavaScript wrapper between document_start and
    // the site's first request, losing the overrides on the old instance.
    if (
        process.env.PL_EXTENSION_BROWSER === "safari" &&
        !Object.prototype.hasOwnProperty.call(navigator, "credentials")
    ) {
        Reflect.defineProperty(navigator, "credentials", { value: credentials, configurable: true });
    }
    const nativeCreate = credentials.create;
    const nativeGet = credentials.get;

    credentials.create = function (options) {
        const native = () => nativeCreate.call(this, options);
        return this === credentials
            ? handleRequest(() => registrationRequest(options), native, options?.signal, options?.publicKey?.timeout)
            : native();
    };
    credentials.get = function (options) {
        if (this === credentials && options?.mediation === "conditional" && options.publicKey)
            return conditionalGet(options, (opts) => nativeGet.call(this, opts));
        const native = () => nativeGet.call(this, options);
        return this === credentials
            ? handleRequest(() => assertionRequest(options), native, options?.signal, options?.publicKey?.timeout)
            : native();
    };
}
