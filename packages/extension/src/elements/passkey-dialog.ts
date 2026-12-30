import { formatDateTime } from "@padloc/app/src/lib/util";
import { connectVerification, openVerification, VerificationDialog } from "./verification-dialog";
import { verificationPort } from "../lib/passkeys/verification-protocol";
import { optionRow } from "@padloc/app/src/elements/select-options";
import { Input } from "@padloc/app/src/elements/input";
import { Select } from "@padloc/app/src/elements/select";
import "@padloc/app/src/elements/button";
import { credentialPrompt, itemOption, createItemOption, newItemFields } from "./credential-dialog";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import browser, { Runtime } from "webextension-polyfill";
import { ApprovalDetails, ApprovalMessage, SavedItem, approvalPortPrefix } from "../lib/passkeys/protocol";

@customElement("pl-passkey-approval")
export class PasskeyApprovalDialog extends VerificationDialog {
    @state()
    private _details?: ApprovalDetails;

    @state()
    private _busy = false;

    @state()
    private _error = "";

    @state()
    private _savedItem?: SavedItem;

    @state()
    private _selectedIndex = 0;

    @query("#itemName")
    private _itemName?: Input;

    @state()
    private _vaultIndex = 0;

    @query("#vault")
    private _vault?: Select<string>;

    @query("#account")
    private _account?: Select<string>;

    // A site request owns the popup. Autofill only borrows its current view.
    private _ownsPopup = false;
    private _port?: Runtime.Port;
    // Only a password submitted with Sign In carries an explicit account choice.
    private _passwordChoice?: string;
    private _openItem?: (id: string) => void;

    static styles = [
        ...VerificationDialog.styles,
        css`
            .saved-item {
                color: var(--passkey-color);
            }

            .error {
                color: var(--color-negative);
            }
        `,
    ];

    get waitingForUnlock() {
        return !!this._details?.locked;
    }

    resume(unlockId: string) {
        if (this.waitingForUnlock) this._port?.postMessage({ action: "resume", unlockId });
    }

    connect(token: string, showUnlock: () => void, openItem: (id: string) => void) {
        // The popup's local snapshot is encrypted even when the worker is
        // unlocked. Only the worker can tell us to prompt for vault unlock.
        let ready!: (promptForUnlock: boolean) => void;
        const initial = new Promise<boolean>((resolve) => (ready = resolve));
        this._ownsPopup = true;
        this._openItem = openItem;
        const port = browser.runtime.connect({ name: approvalPortPrefix + token });
        this._port = port;
        port.onDisconnect.addListener(() => {
            ready(false);
            if (this._port !== port) return;
            this._port = undefined;
            this.done();
        });
        port.onMessage.addListener((data) => {
            const message = data as ApprovalMessage;
            if (this._port !== port) return;
            if ("focusToken" in message) {
                const focused =
                    this.open &&
                    this._busy &&
                    document.hasFocus() &&
                    document.visibilityState === "visible" &&
                    browser.extension.getViews({ type: "popup" }).includes(window);
                return port.postMessage({ focusToken: message.focusToken, focused });
            }
            if ("verified" in message) {
                if (!this.open || !this._details?.verifyBeforeSignIn || !this.verification) return this.done();
                // Keep the worker alive until Sign In, dismissal or the original request deadline.
                this.resetVerification(true);
                this._details = { ...this._details, verifyBeforeSignIn: false };
                const choice = this._passwordChoice;
                this._passwordChoice = undefined;
                if (choice !== undefined) {
                    this._busy = true;
                    port.postMessage({ action: "approve", choice });
                }
                return;
            }
            if ("verification" in message) {
                const prompt = message.verification;
                const details = this._details;
                if (
                    !this.open ||
                    !details ||
                    details.locked ||
                    prompt.stage !== "verify" ||
                    prompt.origin !== details.origin ||
                    prompt.operation !== details.operation ||
                    (details.operation === "get" ? !details.verifyBeforeSignIn : !this._busy)
                )
                    return this.done();
                this._passwordChoice = undefined;
                void this.present(port, prompt);
                return;
            }
            this._passwordChoice = undefined;
            this.resetVerification();
            this._busy = false;
            if ("savedItem" in message) {
                this._port = undefined;
                port.disconnect();
                this._savedItem = message.savedItem;
            } else if ("error" in message) {
                if (message.verifyBeforeSignIn && this._details)
                    this._details = { ...this._details, verifyBeforeSignIn: true };
                this._error = $l(
                    "Padloc could not complete the request. Check that the vault can sync, or choose another provider."
                );
            } else {
                this._details = message;
                this._error = "";
                ready(message.locked && message.operation === "get" && message.promptForUnlock === true);
                if (message.locked) showUnlock();
                else if (!this.open) void this.show();
            }
        });
        return initial;
    }

    disconnectedCallback() {
        this._port?.disconnect();
        super.disconnectedCallback();
    }

    protected done() {
        super.done();
        this._port?.disconnect();
        this._port = undefined;
        if (this._ownsPopup) window.close();
    }

    private async _showSavedItem() {
        const id = this._savedItem?.id;
        if (!id || !this.open) return;
        super.done();
        // Let dialog-close reach the app before the handoff removes the dialog.
        await this.updateComplete;
        this._openItem?.(id);
    }

    private _approve() {
        if (!this._details && this.verification?.operation === "get") {
            // The picker already submitted the choice. Only answer its challenge.
            this.verifyPassword();
            return;
        }
        if (this._busy || !this._details || this._details.locked || !this._port) return;
        const choice =
            this._account?.value ??
            this._details.choices[0]?.id ??
            (this._details.operation === "create" ? "" : undefined);
        if (choice === undefined) return;
        if (this._details.verifyBeforeSignIn) {
            if (this.verifyPassword()) this._passwordChoice = choice;
            return;
        }
        const newItem = this._details.operation === "create" && choice === "";
        // Older workers ignore itemName and save a generated name instead.
        if (newItem && (!this._details.itemName || !this._itemName?.reportValidity())) return;
        const itemName = newItem ? this._itemName?.value.trim() : undefined;
        this._busy = true;
        this._error = "";
        const vaultId = newItem ? this._vault?.value ?? this._details.vaults?.[0]?.value : undefined;
        this._port.postMessage({ action: "approve", choice, itemName, vaultId });
    }

    private _options(details: ApprovalDetails) {
        const create = details.operation === "create";
        const options = details.choices.map(({ id, name, description, created, icon }) => {
            const duplicate =
                created !== undefined &&
                details.choices.some(
                    (other) => other.id !== id && other.name === name && other.description === description
                );
            const subtitle = duplicate ? [description, formatDateTime(created!)].join(" · ") : description;
            if (create) return itemOption(id, name, subtitle, icon, details.favicon);
            return {
                value: id,
                label: [name, subtitle].filter(Boolean).join(" · "),
                content: optionRow("passkey", name, subtitle),
            };
        });
        if (create) options.push(createItemOption(""));
        return options;
    }

    renderContent() {
        if (this.verification && this._details?.operation === "create") return super.renderContent();
        if (this._savedItem) {
            const { id, name } = this._savedItem;
            // A running background worker may predate the icon in the save response.
            const icon = this._savedItem.icon || this._details?.choices.find((item) => item.id === id)?.icon || "web";
            const [before, after] = $l("Saved passkey to {0}.").split("{0}");
            const item = html`<strong class="semibold saved-item"
                ><pl-icon class="inline" aria-hidden="true" .icon=${icon}></pl-icon>&nbsp;<bdi>${name}</bdi></strong
            >`;
            return html`
                ${this.renderHeader($l("Passkey Saved"), "check")}
                <div class="dialog-body" role="status">
                    <div class="padded">
                        <div class="horizontally-margined account">${before}${item}${after}</div>
                    </div>
                </div>
                <footer class="dialog-actions horizontal stretching spacing layout">
                    <pl-button id="openItem" class="primary" @click=${this._showSavedItem}>
                        ${$l("Open Item")}
                    </pl-button>
                    <pl-button id="dismiss" class="transparent" @click=${() => this.done()}>${$l("Dismiss")}</pl-button>
                </footer>
            `;
        }
        const selected = !this._details && this.verification?.operation === "get" ? this.verification : undefined;
        const details: ApprovalDetails | undefined = selected?.origin
            ? {
                  operation: "get",
                  origin: selected.origin,
                  locked: false,
                  choices: [],
                  userName: selected.userName,
                  verifyBeforeSignIn: true,
              }
            : this._details;
        if (!details || details.locked) return html``;
        const create = details.operation === "create";
        const userName = details.userName ?? (details.choices.length === 1 ? details.choices[0].name : undefined);
        const showName = create && this._selectedIndex === details.choices.length;
        const shared =
            create &&
            (showName ? details.vaults?.[this._vaultIndex]?.shared : details.choices[this._selectedIndex]?.shared);
        const needsReload = showName && !details.itemName;
        const canApprove = create || !!selected || details.choices.length > 0;
        return html`
            ${this.renderHeader(create ? $l("Save Passkey") : $l("Sign In"), "passkey")}
            <div class="dialog-body">
                <div class="padded vertical layout dialog-fields">
                    ${credentialPrompt(
                        create
                            ? $l("Save passkey in Padloc?")
                            : canApprove
                            ? $l("Use passkey to sign in?")
                            : $l("No matching passkeys in Padloc."),
                        details.origin.startsWith("https://") ? new URL(details.origin).host : details.origin,
                        userName
                    )}
                    ${create || details.choices.length > 1 || details.choices[0]?.shared
                        ? html`<div class="vertical layout">
                              <pl-select
                                  id="account"
                                  ?disabled=${this._busy || this._passwordChoice !== undefined}
                                  .label=${create ? $l("Save to") : $l("Passkey")}
                                  .options=${this._options(details)}
                                  .selectedIndex=${this._selectedIndex}
                                  @change=${() => (this._selectedIndex = this._account!.selectedIndex)}
                              ></pl-select>
                              ${create && details.itemName
                                  ? newItemFields(
                                        showName,
                                        details.itemName,
                                        this._busy,
                                        details.vaults && (details.vaults.length > 1 || details.vaults[0]?.shared)
                                            ? html`<pl-select
                                                  id="vault"
                                                  .label=${$l("Target Vault")}
                                                  .options=${details.vaults}
                                                  .selectedIndex=${this._vaultIndex}
                                                  @change=${() => (this._vaultIndex = this._vault!.selectedIndex)}
                                              ></pl-select>`
                                            : undefined
                                    )
                                  : nothing}
                          </div>`
                        : nothing}
                    ${shared
                        ? html`<div class="small horizontally-margined">
                              ${$l("Anyone with access to this vault can sign in with this passkey.")}
                          </div>`
                        : nothing}
                    ${details.verifyBeforeSignIn ? this.renderPasswordDrawer(this._approve) : nothing}
                    <div class="small error" role="alert" ?hidden=${!needsReload && !this._error}>
                        ${needsReload
                            ? $l(
                                  "Reload the Padloc extension and refresh this website to save a new item with a custom name."
                              )
                            : this._error}
                    </div>
                </div>
            </div>
            <footer class="dialog-actions vertical spacing layout">
                <pl-button
                    id="approve"
                    class="primary"
                    ?hidden=${!canApprove}
                    ?disabled=${this._busy ||
                    needsReload ||
                    (details.verifyBeforeSignIn && (this.verifying || !this.showPassword))}
                    @click=${this._approve}
                >
                    ${this._busy ? $l("Working…") : create ? $l("Save Passkey") : $l("Sign In")}
                </pl-button>
                ${selected
                    ? nothing
                    : html`<pl-button
                          id="native"
                          ?disabled=${this._busy}
                          @click=${() => this._port?.postMessage({ action: "native" })}
                      >
                          ${$l("Use Another Provider")}
                      </pl-button>`}
                <pl-button id="cancel" class="transparent" ?disabled=${this._busy} @click=${() => this.done()}>
                    ${$l("Cancel")}
                </pl-button>
            </footer>
        `;
    }
}

// The worker retains the selected credential. Both autofill surfaces only
// need the account label and the verification challenge for that selection.
export const openAutofillSignIn = (onClose: () => void) => openVerification(new PasskeyApprovalDialog(), onClose);
export const verifyInline = (token: string) =>
    connectVerification(verificationPort + token, new PasskeyApprovalDialog());
