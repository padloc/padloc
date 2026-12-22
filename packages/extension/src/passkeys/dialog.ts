import { Dialog } from "@padloc/app/src/elements/dialog";
import { optionRow } from "@padloc/app/src/elements/select-options";
import { Select } from "@padloc/app/src/elements/select";
import "@padloc/app/src/elements/button";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import browser, { Runtime } from "webextension-polyfill";
import { ApprovalDetails, ApprovalMessage, approvalPortPrefix } from "./protocol";

@customElement("pl-passkey-approval")
export class PasskeyApprovalDialog extends Dialog<void, void> {
    readonly hideApp = true;
    dismissOnTapOutside = false;

    @state()
    private _details?: ApprovalDetails;

    @state()
    private _busy = false;

    @state()
    private _error = "";

    @state()
    private _createdItemId?: string;

    @query("#account")
    private _account?: Select<string>;

    private _port?: Runtime.Port;
    private _openItem?: (id: string) => void;

    static styles = [
        ...Dialog.styles,
        css`
            .site,
            .account {
                overflow-wrap: anywhere;
                unicode-bidi: isolate;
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
        this._openItem = openItem;
        const port = browser.runtime.connect({ name: approvalPortPrefix + token });
        this._port = port;
        port.onDisconnect.addListener(() => {
            if (this._port !== port) return;
            this._port = undefined;
            this.done();
        });
        port.onMessage.addListener((data) => {
            const message = data as ApprovalMessage;
            this._busy = false;
            if ("createdItemId" in message) {
                this._port = undefined;
                port.disconnect();
                this._createdItemId = message.createdItemId;
            } else if ("error" in message) {
                this._error = $l(
                    "Padloc could not complete the request. Check that the vault can sync, or choose another provider."
                );
            } else {
                this._details = message;
                this._error = "";
                if (message.locked) showUnlock();
                else if (!this.open) void this.show();
            }
        });
    }

    disconnectedCallback() {
        this._port?.disconnect();
        super.disconnectedCallback();
    }

    protected done() {
        super.done();
        this._port?.disconnect();
        this._port = undefined;
        window.close();
    }

    private async _showCreatedItem() {
        const id = this._createdItemId;
        if (!id || !this.open) return;
        super.done();
        // Let dialog-close reach the app before the handoff removes the dialog.
        await this.updateComplete;
        this._openItem?.(id);
    }

    private _approve() {
        if (this._busy || !this._details?.accounts.length || this._details.locked || !this._port) return;
        this._busy = true;
        this._error = "";
        const itemId = this._account?.value || this._details.accounts[0]?.id;
        this._port.postMessage({ action: "approve", itemId });
    }

    renderContent() {
        if (this._createdItemId) {
            return html`
                <div role="status">${this.renderHeader($l("Passkey saved"), "check", true)}</div>
                <footer class="dialog-actions horizontal evenly stretching spacing layout">
                    <pl-button id="openItem" class="primary stretch" @click=${this._showCreatedItem}>
                        ${$l("Open item")}
                    </pl-button>
                    <pl-button id="dismiss" class="transparent" @click=${() => this.done()}>${$l("Dismiss")}</pl-button>
                </footer>
            `;
        }
        const details = this._details;
        if (!details || details.locked) return html``;
        const create = details.operation === "create";
        return html`
            ${this.renderHeader(
                create ? $l("Save a passkey in Padloc") : $l("Sign in with a Padloc passkey"),
                "lock",
                true
            )}
            <div class="dialog-body">
                <div class="padded vertical double-spacing layout">
                    <div class="site bold text-centering" dir="ltr">${details.origin}</div>
                    ${!details.accounts.length
                        ? html`<div class="text-centering">${$l("No matching passkeys in Padloc.")}</div>`
                        : details.accounts.length > 1
                        ? html`
                              <pl-select
                                  id="account"
                                  .label=${$l("Passkey")}
                                  .options=${details.accounts.map(({ id, name }) => ({
                                      value: id,
                                      label: name,
                                      content: optionRow("lock", name),
                                  }))}
                                  .selectedIndex=${0}
                              ></pl-select>
                          `
                        : html`<div class="account text-centering" dir="auto">${details.accounts[0]?.name}</div>`}
                    <div class="small error" role="alert" ?hidden=${!this._error}>${this._error}</div>
                </div>
            </div>
            <footer class="dialog-actions vertical spacing layout">
                <pl-button
                    id="approve"
                    class="primary"
                    ?hidden=${!details.accounts.length}
                    ?disabled=${this._busy}
                    @click=${this._approve}
                >
                    ${this._busy ? $l("Working…") : create ? $l("Save passkey") : $l("Sign in")}
                </pl-button>
                <div class="horizontal spacing layout">
                    <pl-button
                        id="native"
                        class="stretch"
                        ?disabled=${this._busy}
                        @click=${() => this._port?.postMessage({ action: "native" })}
                    >
                        ${$l("Use another provider")}
                    </pl-button>
                    <pl-button id="cancel" class="transparent" ?disabled=${this._busy} @click=${() => this.done()}>
                        ${$l("Cancel")}
                    </pl-button>
                </div>
            </footer>
        `;
    }
}
