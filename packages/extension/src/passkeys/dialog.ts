import { formatDateTime } from "@padloc/app/src/lib/util";
import { Dialog } from "@padloc/app/src/elements/dialog";
import { optionRow } from "@padloc/app/src/elements/select-options";
import { Input } from "@padloc/app/src/elements/input";
import { Select } from "@padloc/app/src/elements/select";
import "@padloc/app/src/elements/button";
import "@padloc/app/src/elements/drawer";
import "@padloc/app/src/elements/rich-content";
import "@padloc/app/src/elements/item-icon";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import browser, { Runtime } from "webextension-polyfill";
import { ApprovalDetails, ApprovalMessage, SavedItem, approvalPortPrefix } from "./protocol";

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
            if ("savedItem" in message) {
                this._port = undefined;
                port.disconnect();
                this._savedItem = message.savedItem;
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

    private async _showSavedItem() {
        const id = this._savedItem?.id;
        if (!id || !this.open) return;
        super.done();
        // Let dialog-close reach the app before the handoff removes the dialog.
        await this.updateComplete;
        this._openItem?.(id);
    }

    private _approve() {
        if (this._busy || !this._details || this._details.upgrade || this._details.locked || !this._port) return;
        const choice =
            this._account?.value ??
            this._details.choices[0]?.id ??
            (this._details.operation === "create" ? "" : undefined);
        if (choice === undefined) return;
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
            return {
                value: id,
                label: [name, subtitle].filter(Boolean).join(" · "),
                content: optionRow(
                    create
                        ? html`<pl-item-icon
                              style="align-self: flex-start"
                              aria-hidden="true"
                              icon=${icon}
                              favicon=${details.favicon || nothing}
                          ></pl-item-icon>`
                        : "passkey",
                    name,
                    subtitle
                ),
            };
        });
        if (create) {
            const label = $l("Create New Item");
            options.push({ value: "", label, content: optionRow("add", label) });
        }
        return options;
    }

    renderContent() {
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
        const details = this._details;
        if (!details || details.locked) return html``;
        const create = details.operation === "create";
        const userName = create ? details.userName : details.choices.length === 1 ? details.choices[0].name : undefined;
        const showName = create && this._selectedIndex === details.choices.length;
        const shared =
            create &&
            (showName ? details.vaults?.[this._vaultIndex]?.shared : details.choices[this._selectedIndex]?.shared);
        const needsReload = showName && !details.itemName;
        const canApprove = !details.upgrade && (create || details.choices.length > 0);
        return html`
            ${this.renderHeader(create ? $l("Save Passkey") : $l("Sign In"), "passkey")}
            <div class="dialog-body">
                ${details.upgrade
                    ? html`<div class="padded" style="max-height: 55vh; overflow: auto">
                          <pl-rich-content
                              .type=${details.upgrade.type}
                              .content=${details.upgrade.content || $l("Feature Unavailable")}
                          ></pl-rich-content>
                      </div>`
                    : nothing}
                <div class="padded vertical layout dialog-fields" ?hidden=${!!details.upgrade}>
                    <div class="horizontally-margined vertical spacing layout">
                        <div>
                            ${create
                                ? $l("Save passkey in Padloc?")
                                : canApprove
                                ? $l("Use passkey to sign in?")
                                : $l("No matching passkeys in Padloc.")}
                        </div>
                        <div class="small subtle bottom-margined vertical half-spacing layout">
                            <div class="horizontal half-spacing center-aligning layout">
                                <pl-icon icon="web"></pl-icon>
                                <bdi class="site stretch" dir="ltr">${new URL(details.origin).hostname}</bdi>
                            </div>
                            ${userName
                                ? html`<div class="horizontal half-spacing center-aligning layout">
                                      <pl-icon icon="user"></pl-icon>
                                      <bdi class="account stretch" dir="auto">${userName}</bdi>
                                  </div>`
                                : nothing}
                        </div>
                    </div>
                    ${create || details.choices.length > 1 || details.choices[0]?.shared
                        ? html`<div class="vertical layout">
                              <pl-select
                                  id="account"
                                  .label=${create ? $l("Save to") : $l("Passkey")}
                                  .options=${this._options(details)}
                                  .selectedIndex=${this._selectedIndex}
                                  @change=${() => (this._selectedIndex = this._account!.selectedIndex)}
                              ></pl-select>
                              ${create && details.itemName
                                  ? html`<pl-drawer ?collapsed=${!showName} ?inert=${!showName}
                                        ><div style="padding-top: var(--spacing)">
                                            <pl-input
                                                id="itemName"
                                                .label=${$l("Name")}
                                                .placeholder=${$l("Enter Item Name")}
                                                .value=${details.itemName}
                                                required
                                                pattern=".*\\S.*"
                                                ?disabled=${this._busy}
                                            ></pl-input>
                                            ${details.vaults && (details.vaults.length > 1 || details.vaults[0]?.shared)
                                                ? html`<pl-select
                                                      id="vault"
                                                      .label=${$l("Target Vault")}
                                                      .options=${details.vaults}
                                                      .selectedIndex=${this._vaultIndex}
                                                      @change=${() => (this._vaultIndex = this._vault!.selectedIndex)}
                                                  ></pl-select>`
                                                : nothing}
                                        </div></pl-drawer
                                    >`
                                  : nothing}
                          </div>`
                        : nothing}
                    ${shared
                        ? html`<div class="small horizontally-margined">
                              ${$l("Anyone with access to this vault can sign in with this passkey.")}
                          </div>`
                        : nothing}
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
                    ?disabled=${this._busy || needsReload}
                    @click=${this._approve}
                >
                    ${this._busy ? $l("Working…") : create ? $l("Save Passkey") : $l("Sign In")}
                </pl-button>
                <pl-button
                    id="native"
                    ?disabled=${this._busy}
                    @click=${() => this._port?.postMessage({ action: "native" })}
                >
                    ${$l("Use Another Provider")}
                </pl-button>
                <pl-button id="cancel" class="transparent" ?disabled=${this._busy} @click=${() => this.done()}>
                    ${$l("Cancel")}
                </pl-button>
            </footer>
        `;
    }
}
