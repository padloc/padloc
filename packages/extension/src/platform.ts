import { extensionView } from "./sidebar";
import { PublicKeyAuthClient } from "@padloc/core/src/auth/public-key";
import { StartRegisterAuthenticatorResponse, StartAuthRequestResponse } from "@padloc/core/src/api";
import type { PasskeyVerificationMode } from "@padloc/core/src/platform";
import type { Account } from "@padloc/core/src/account";
import { StubBiometricKeyStore } from "@padloc/core/src/platform";
import { SafariBiometricKeyStore } from "./safari-biometric";
import browser from "webextension-polyfill";
import { supportsExtensionBiometrics } from "./biometric";
import { WebPlatform } from "@padloc/app/src/lib/platform";
import { webAuthnClient } from "@padloc/app/src/lib/auth/webauthn";
import { AuthType } from "@padloc/core/src/auth";
import { ExtensionLocalStorage } from "./storage";

import { VerificationStore } from "./passkeys/verification-store";

export class ExtensionPlatform extends WebPlatform {
    private verificationStore = new VerificationStore(browser.storage.local);
    passkeyVerification = {
        mode: (account: Account, enrolled: boolean) => this.verificationStore.mode(account, location.origin, enrolled),
        subscribe: (id: string, changed: () => void) => {
            const key = this.verificationStore.key({ id }, false);
            const imported = this.verificationStore.key({ id }, true);
            const listener = (changes: Record<string, unknown>, area: string) => {
                if (area === "local" && (key in changes || imported in changes)) changed();
            };
            browser.storage.onChanged.addListener(listener);
            return () => browser.storage.onChanged.removeListener(listener);
        },
        manage: async (accountId: string, mode: PasskeyVerificationMode) => {
            const { manageVerification } = await import("./passkeys/verify");
            await manageVerification(accountId, mode);
        },
        reuse: this.verificationStore.reuse.bind(this.verificationStore),
    };
    storage = new ExtensionLocalStorage();
    extensionView = extensionView;
    clearFrameApprovals =
        process.env.PL_EXTENSION_BROWSER === "chromium"
            ? async () => {
                  const keys = Object.keys(await browser.storage.local.get(null)).filter((key) =>
                      key.startsWith("frameApproval:")
                  );
                  if (keys.length) await browser.storage.local.remove(keys);
              }
            : undefined;

    biometricKeyStore =
        process.env.PL_EXTENSION_BROWSER === "safari"
            ? new SafariBiometricKeyStore(browser)
            : new StubBiometricKeyStore();
    private _publicKeyAuthClient = new PublicKeyAuthClient(this.biometricKeyStore);
    readonly platformAuthType =
        process.env.PL_EXTENSION_BROWSER === "safari" ? AuthType.PublicKey : AuthType.WebAuthnPlatform;

    protected async _prepareRegisterAuthenticator(res: StartRegisterAuthenticatorResponse) {
        return process.env.PL_EXTENSION_BROWSER === "safari" && res.type === AuthType.PublicKey
            ? this._publicKeyAuthClient.prepareRegistration(res.data)
            : super._prepareRegisterAuthenticator(res);
    }

    protected async _prepareCompleteAuthRequest(res: StartAuthRequestResponse) {
        return process.env.PL_EXTENSION_BROWSER === "safari" && res.type === AuthType.PublicKey
            ? this._publicKeyAuthClient.prepareAuthentication(res.data)
            : super._prepareCompleteAuthRequest(res);
    }

    private _firefoxVersion = "";
    private _browserReady = this._initBrowser();

    private async _initBrowser() {
        if (process.env.PL_EXTENSION_BROWSER === "firefox") {
            try {
                this._firefoxVersion = (await browser.runtime.getBrowserInfo()).version;
            } catch (e) {
                // Fail closed if this runtime cannot identify its Firefox version.
            }
        }
    }

    get supportedAuthTypes() {
        if (process.env.PL_EXTENSION_BROWSER === "safari") return [AuthType.Email, AuthType.Totp, AuthType.PublicKey];
        return [
            AuthType.Email,
            AuthType.Totp,
            ...(supportsExtensionBiometrics(
                process.env.PL_EXTENSION_BROWSER,
                this._firefoxVersion,
                process.env.PL_WEB_EXTENSION_FIREFOX_ID
            ) && webAuthnClient.supportsType(AuthType.WebAuthnPlatform)
                ? [AuthType.WebAuthnPlatform]
                : []),
        ];
    }

    async supportsPlatformAuthenticator() {
        if (process.env.PL_EXTENSION_BROWSER === "safari") return this.biometricKeyStore.isSupported();
        await Promise.all([webAuthnClient.ready, this._browserReady]);
        return this.supportedAuthTypes.includes(AuthType.WebAuthnPlatform);
    }

    async getDeviceInfo() {
        const info = await super.getDeviceInfo();
        info.description = `${info.browser} extension on ${info.platform}`;
        info.runtime = "extension";
        return info;
    }
}
