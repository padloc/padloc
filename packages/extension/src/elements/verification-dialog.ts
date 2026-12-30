import type { PasskeyVerificationMode } from "../lib/passkeys/verification-protocol";
import browser, { Runtime } from "webextension-polyfill";
import { startAuthentication, startRegistration, WebAuthnAbortService } from "@simplewebauthn/browser";
import { html, nothing } from "lit";
import "@padloc/app/src/elements/button";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement, state, query } from "lit/decorators.js";
import { Dialog } from "@padloc/app/src/elements/dialog";
import type { PasswordInput } from "@padloc/app/src/elements/password-input";
import "@padloc/app/src/elements/password-input";
import { isSidebar } from "../lib/sidebar";
import { credentialPrompt, credentialStyles } from "./credential-dialog";
import { VerificationMessage, managePort, VerificationPrompt } from "../lib/passkeys/verification-protocol";

async function device(prompt: VerificationPrompt) {
    if (process.env.PL_EXTENSION_BROWSER === "safari") return;
    const { challenge, deviceId } = prompt;
    const rpId = prompt.rpId === location.origin ? undefined : prompt.rpId;
    if (prompt.stage === "enroll")
        return startRegistration({
            optionsJSON: {
                rp: { id: rpId, name: "Padloc" },
                challenge,
                user: { id: btoa(crypto.randomUUID()), name: "Padloc", displayName: $l("Passkey Verification") },
                pubKeyCredParams: [
                    { type: "public-key", alg: -7 },
                    { type: "public-key", alg: -257 },
                ],
                authenticatorSelection: {
                    authenticatorAttachment: "platform",
                    userVerification: "required",
                    residentKey: "discouraged",
                },
                attestation: "none",
                timeout: 60000,
            },
        });
    return startAuthentication({
        optionsJSON: {
            challenge,
            rpId,
            userVerification: "required",
            timeout: 60000,
            allowCredentials: [{ type: "public-key", id: deviceId!, transports: ["internal"] }],
        },
    });
}

// Firefox may dismiss its toolbar popup when WebAuthn takes focus.
const manualDevice = process.env.PL_EXTENSION_BROWSER === "firefox" && !isSidebar;

@customElement("pl-passkey-verification")
export class VerificationDialog extends Dialog<void, void> {
    readonly hideApp = true;
    dismissOnTapOutside = false;
    static styles = [...Dialog.styles, credentialStyles];

    @state() protected verification?: VerificationPrompt;
    @state() protected verifying = false;
    @query("#masterPassword") private password?: PasswordInput;
    private channel?: Runtime.Port;
    private heartbeat?: number;
    private devicePending = false;

    async present(port: Runtime.Port, prompt: VerificationPrompt) {
        this.resetVerification();
        this.channel = port;
        this.verification = prompt;
        // Bound by the worker's request deadline.
        this.heartbeat = window.setInterval(() => port.postMessage("pending"), 20000);
        await this.updateComplete;
        if (!this.open || this.verification !== prompt) return;
        if (
            !manualDevice &&
            !prompt.error &&
            (prompt.stage === "enroll" || (prompt.stage === "verify" && prompt.deviceId))
        ) {
            if (document.hasFocus()) void this.verifyDevice();
            else window.addEventListener("focus", this.verifyDevice, { once: true });
        } else this.password?.focus();
    }

    protected resetVerification(keepAlive = false) {
        window.removeEventListener("focus", this.verifyDevice);
        if (!keepAlive) clearInterval(this.heartbeat);
        if (this.devicePending) {
            this.devicePending = false;
            WebAuthnAbortService.cancelCeremony();
        }
        if (this.password) this.password.value = "";
        this.channel = undefined;
        this.verification = undefined;
        this.verifying = false;
    }

    protected done() {
        this.resetVerification();
        super.done();
    }

    disconnectedCallback() {
        if (this.open) this.done();
        super.disconnectedCallback();
    }

    protected verifyDevice = async () => {
        const prompt = this.verification;
        if (!prompt || !this.open || this.verifying) return;
        this.verifying = true;
        try {
            this.devicePending = process.env.PL_EXTENSION_BROWSER !== "safari";
            const response = await device(prompt);
            if (this.verification !== prompt) return;
            this.devicePending = false;
            this.channel?.postMessage({ verificationReply: { action: "device", response } });
        } catch {
            if (this.verification === prompt) await this.present(this.channel!, { ...prompt, error: true });
        }
    };

    protected verifyPassword() {
        if (this.verifying || !this.showPassword || !this.password?.reportValidity() || !this.password.value)
            return false;
        this.verifying = true;
        this.channel?.postMessage({ verificationReply: { action: "password", password: this.password.value } });
        this.password.value = "";
        return true;
    }

    protected get showPassword() {
        const prompt = this.verification;
        return prompt?.stage === "verify" && (!prompt.deviceId || !!prompt.error || manualDevice);
    }

    protected renderPasswordDrawer(submit: () => void) {
        const show = this.showPassword;
        return html`<pl-drawer ?collapsed=${!show} ?inert=${!show}>
                ${show
                    ? html`<pl-password-input
                          id="masterPassword"
                          required
                          .disabled=${this.verifying}
                          .placeholder=${$l("Master Password")}
                          .label=${$l("Master Password")}
                          @enter=${submit}
                          @escape=${this.dismiss}
                      >
                          ${this.verification?.deviceId
                              ? html`<pl-button
                                    slot="after"
                                    class="slim right-half-margined transparent round"
                                    ?disabled=${this.verifying}
                                    title=${$l("Verify with Device")}
                                    .label=${$l("Verify with Device")}
                                    @click=${this.verifyDevice}
                                >
                                    <pl-icon icon="fingerprint"></pl-icon>
                                </pl-button>`
                              : nothing}
                      </pl-password-input>`
                    : nothing}
            </pl-drawer>
            ${this.verification?.error
                ? html`<div class="negative highlighted small horizontally-margined" role="alert">
                      <pl-icon icon="warning" class="inline" aria-hidden="true"></pl-icon>
                      ${$l("Verification failed. Please try again.")}
                  </div>`
                : nothing}`;
    }

    renderContent() {
        const prompt = this.verification;
        if (!prompt) return html``;
        const { origin, stage, change } = prompt;
        const title =
            change === "session"
                ? $l("No extra verification")
                : change === "biometric"
                ? $l("Use biometric verification")
                : change === "password"
                ? $l("Require Master Password")
                : $l("Passkey Verification");
        return html`
            ${this.renderHeader(title, "fingerprint")}
            <div class="dialog-body">
                <div class="padded vertical layout dialog-fields">
                    ${origin
                        ? credentialPrompt($l("Verify to create a passkey"), origin)
                        : html`<div class="horizontally-margined">
                              ${change === "session"
                                  ? $l(
                                        "Anyone with access to your unlocked vault can use your passkeys, even when a website requires verification."
                                    )
                                  : stage === "enroll"
                                  ? $l("Use your device to verify passkey requests in this browser.")
                                  : this.showPassword
                                  ? $l("Enter your master password to change verification settings.")
                                  : $l("Verify with Device")}
                          </div>`}
                    ${stage === "verify" || prompt.error ? this.renderPasswordDrawer(this.verifyPassword) : nothing}
                </div>
            </div>
            <footer class="dialog-actions vertical spacing layout">
                ${this.showPassword
                    ? html`<pl-button class="primary" ?disabled=${this.verifying} @click=${this.verifyPassword}
                          >${$l("Verify with Master Password")}</pl-button
                      >`
                    : html`<pl-button class="primary" ?disabled=${this.verifying} @click=${this.verifyDevice}>
                          ${stage === "enroll" ? $l("Enable Device Verification") : $l("Verify with Device")}
                      </pl-button>`}
                <pl-button class="transparent" @click=${this.dismiss}>${$l("Cancel")}</pl-button>
            </footer>
        `;
    }
}

export function openVerification(dialog: VerificationDialog, onClose: () => void) {
    document.querySelector("pl-app")!.appendChild(dialog);
    void dialog.show().then(async () => {
        onClose();
        await dialog.updateComplete;
        dialog.remove();
    });
    return dialog;
}

export function connectVerification(
    name: string,
    view: VerificationDialog,
    change?: { accountId: string; mode: PasskeyVerificationMode }
) {
    const port = browser.runtime.connect({ name });
    return new Promise<void>((resolve, reject) => {
        let dialog: VerificationDialog | undefined;
        const close = () => {
            port.disconnect();
            resolve();
        };
        port.onDisconnect.addListener(() => {
            if (!dialog && change !== undefined) return reject(new Error("Verification unavailable"));
            dialog?.dismiss();
            resolve();
        });
        port.onMessage.addListener((message) => {
            const { verification } = message as VerificationMessage;
            if (!verification || !!verification.origin !== (change === undefined)) return close();
            dialog ??= openVerification(view, close);
            void dialog.present(port, verification);
        });
        if (change !== undefined) port.postMessage(change);
    });
}

export const manageVerification = (accountId: string, mode: PasskeyVerificationMode) =>
    connectVerification(managePort, new VerificationDialog(), { accountId, mode });
