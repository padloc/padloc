import { orderPasskeys, Passkey } from "@padloc/core/src/passkey";
import { rowActions, rowActionStyles } from "./row-actions";
import { vaultLabel } from "./vault-label";
import "./item-icon";
import "./popover";
import { until } from "lit/directives/until.js";
import { keyed } from "lit-html/directives/keyed.js";
import type { ActiveTabActions, ItemAction } from "./items-list";
import { detailActions } from "../lib/item-autofill";
import { repeat } from "lit/directives/repeat.js";
import {
    VaultItemID,
    Field,
    FieldDef,
    FIELD_DEFS,
    VaultItem,
    FieldType,
    AuditType,
    ITEM_HISTORY_ENTRIES_LIMIT,
} from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { AttachmentInfo } from "@padloc/core/src/attachment";
import { parseURL } from "@padloc/core/src/otp";
import { formatDateFromNow, formatDateTime } from "../lib/util";
import { alert, confirm, dialog } from "../lib/dialog";
import { app, router } from "../globals";
import { shared } from "../styles";
import { setClipboard } from "../lib/clipboard";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import "./icon";
import { Input } from "./input";
import { TagsInput } from "./tags-input";
import { MoveItemsDialog } from "./move-items-dialog";
import { fieldActionLabel, FieldElement, fieldHeaderStyles } from "./field";
import "./field";
import { GeneratorDialog } from "./generator-dialog";
import { AttachmentDialog } from "./attachment-dialog";
import { UploadDialog } from "./upload-dialog";
import { QRDialog } from "./qr-dialog";
import "./scroller";
import "./button";
import "./list";
import "./attachment";
import { customElement, property, query, queryAll, state } from "lit/decorators.js";
import { nothing, css, html, LitElement } from "lit";
import { checkFeatureDisabled } from "../lib/provisioning";
import { auditVaults } from "../lib/audit";
import { Popover } from "./popover";
import { historyByline, HistoryEntryDialog, historyRestoreLabel } from "./history-entry-dialog";

@customElement("pl-item-view")
export class ItemView extends Routing(StateMixin(LitElement)) {
    routePattern = /^items(?:\/([^\/]+)(?:\/([^\/]+))?)?/;

    @property({ attribute: false })
    activeTabActions?: ActiveTabActions;

    private _displayedItem?: { id: string; updated: number };
    private _preview?: { button: HTMLElement; clear: () => void };

    @property()
    itemId: VaultItemID = "";

    @property({ type: Boolean, reflect: true })
    readonly = false;

    @property({ type: Boolean })
    isNew: boolean = false;

    get hasChanges() {
        return this._editing;
    }

    private get _item() {
        const found = (this.itemId && app.getItem(this.itemId)) || null;
        return found && found.item;
    }

    private get _vault() {
        const found = (this.itemId && app.getItem(this.itemId)) || null;
        return found && found.vault;
    }

    private get _org() {
        return this._vault?.org ? app.getOrg(this._vault.org.id) : null;
    }

    private get _isEditable() {
        return this._vault && app.isEditable(this._vault);
    }

    @state()
    private _editing: boolean = false;

    @state()
    private _fields: Field[] = [];

    @state()
    private _passkeyOrder?: string[];

    @state()
    private _removedPasskeys = new Set<string>();

    @state()
    private _expiresAfter?: number;

    @state()
    private _isDraggingFileToAttach: boolean = false;

    @query("#nameInput")
    private _nameInput: Input;

    @query("pl-tags-input")
    private _tagsInput: TagsInput;

    @query("#addFieldPopover")
    private _addFieldPopover: Popover;

    @queryAll("pl-field")
    private _fieldInputs: FieldElement[];

    @query("input[type='file']")
    private _fileInput: HTMLInputElement;

    @dialog("pl-move-items-dialog")
    private _moveItemsDialog: MoveItemsDialog;

    @dialog("pl-generator-dialog")
    private _generatorDialog: GeneratorDialog;

    @dialog("pl-attachment-dialog")
    private _attachmentDialog: AttachmentDialog;

    @dialog("pl-upload-dialog")
    private _uploadDialog: UploadDialog;

    @dialog("pl-qr-dialog")
    private _qrDialog: QRDialog;

    @query("#expiresAfter")
    private _expiresAfterInput: Input;

    @dialog("pl-history-entry-dialog")
    private _historyEntryDialog: HistoryEntryDialog;

    async handleRoute(
        [id, mode]: [string, string],
        { action, actionIndex, ...routerParams }: { [prop: string]: string }
    ) {
        this._endPreview();
        this._displayedItem = undefined;
        this.itemId = id;

        if (this.itemId && !this._item) {
            this.redirect("items");
        }

        this.isNew = mode === "new";

        if (["new", "edit"].includes(mode)) {
            if (!this._isEditable) {
                this.redirect(`items/${this.itemId}`);
                return;
            }
            this._editing = true;
            setTimeout(async () => {
                switch (action) {
                    case "addAttachment":
                        this.addAttachment();
                        break;
                    case "editField":
                        this._fieldInputs[Number(actionIndex || 0)]?.focus();
                        break;
                    case "editTags":
                        this._tagsInput.focus();
                        break;
                    case "addExpiration":
                        this._expiresAfter = 30;
                        await this.updateComplete;
                        this._expiresAfterInput.selectAll();
                        break;
                    default:
                        this._nameInput?.focus();
                }
            }, 150);
        } else {
            this._editing = false;
        }

        this.router.params = routerParams;

        await this.updateComplete;
        this._itemChanged();

        await this.updateComplete;

        const item = this._item;
        if (item) {
            app.updateLastUsed(item);
        }
    }

    async addAttachment() {
        if (this._checkAttachmentsDisabled()) {
            return;
        }
        await this.updateComplete;
        this._fileInput.click();
    }

    private _checkHistoryDisabled() {
        return this._org
            ? checkFeatureDisabled(app.getOrgFeatures(this._org).itemHistory, this._org.isOwner(app.account!))
            : checkFeatureDisabled(app.getAccountFeatures().itemHistory);
    }

    private _checkAttachmentsDisabled() {
        return this._org
            ? checkFeatureDisabled(app.getOrgFeatures(this._org).attachments, this._org.isOwner(app.account!))
            : checkFeatureDisabled(app.getAccountFeatures().attachments);
    }

    private _checkTotpDisabled() {
        return this._org
            ? checkFeatureDisabled(app.getOrgFeatures(this._org).totpField, this._org.isOwner(app.account!))
            : checkFeatureDisabled(app.getAccountFeatures().totpField);
    }

    private _checkNotesDisabled() {
        return this._org
            ? checkFeatureDisabled(app.getOrgFeatures(this._org).notesField, this._org.isOwner(app.account!))
            : checkFeatureDisabled(app.getAccountFeatures().notesField);
    }

    private async _copyToClipboard(item: VaultItem, field: Field) {
        setClipboard(await field.transform(), `${item.name} / ${field.name}`);
    }

    private _addFieldClicked(e: MouseEvent) {
        e.stopPropagation();
        this._addFieldPopover.show();
    }

    private async _addExpiresAfter() {
        if (this._editing) {
            this._expiresAfter = 30;
            await this.updateComplete;
            this._expiresAfterInput.selectAll();
        } else {
            this.edit("addExpiration");
        }
    }

    private _isExpired() {
        if (!this._item) {
            return false;
        }

        return this._item.auditResults.some((auditResult) => auditResult.type === AuditType.ExpiredItem);
    }

    static styles = [
        shared,
        fieldHeaderStyles,
        rowActionStyles,
        css`
            :host {
                display: block;
                position: relative;
                background: var(--color-background);
            }

            header {
                overflow: visible;
                z-index: 10;
            }

            .back-button {
                margin-right: -0.4em;
                z-index: 1;
            }

            .favorite-button {
                --button-color: var(--color-shade-5);
                --button-toggled-background: transparent;
                --button-toggled-border-color: transparent;
                --button-toggled-color: var(--color-favorite);
                --button-toggled-weight: var(--font-weight-bold);
            }

            .autofill-actions {
                display: flex;
                flex-wrap: wrap;
                gap: var(--spacing);
                padding: var(--spacing) var(--spacing) 0;
            }

            .autofill-actions pl-button {
                flex: 1 1 auto;
                min-width: 0;
            }

            .content .fields pl-field.list-item {
                box-shadow: none;
            }

            .passkey-row + .passkey-row,
            .fields pl-field.list-item:not(:first-child),
            .attachments pl-attachment.list-item:not(:first-child) {
                --divider-start: calc(var(--spacing) + 1.5em);
            }

            .content .border-top,
            .content .border-bottom,
            .fields pl-field.list-item:not(:first-child),
            .attachments pl-attachment.list-item:not(:first-child) {
                border-image: linear-gradient(
                        to right,
                        transparent var(--divider-start, var(--spacing)),
                        var(--border-color) var(--divider-start, var(--spacing)) calc(100% - var(--spacing)),
                        transparent calc(100% - var(--spacing))
                    )
                    1;
            }

            .fields,
            .attachments,
            .expiration,
            .history {
                margin: 1em 0;
            }

            .section-header {
                margin: 0 calc(2 * var(--spacing)) var(--spacing) 1.2em;
            }

            .reordering {
                position: relative;
                z-index: 2;
                background: var(--color-background);
                box-shadow: 0 3px 12px #0002;
            }
            .passkey-details {
                margin: 0 0.4em 0.4em 1.5em;
                overflow-wrap: anywhere;
            }

            .field-selector {
                max-height: calc(100vh - 5em);
                overflow: auto;
            }

            .history-line {
                position: relative;
                width: 2em;
                margin-left: 0.6em;
                margin-right: 0.5em;
            }

            .history-line::before {
                content: "";
                display: block;
                position: absolute;
                width: 1px;
                height: 100%;
                background: var(--border-color);
                left: calc(1em - 0.5px);
            }

            .history-line pl-icon {
                box-sizing: content-box;
                font-size: var(--font-size-small);
                width: 1em;
                height: 1em;
                padding: 0.3em;
                border: 1px solid var(--button-border-color);
                border-radius: 50%;
                background: var(--button-background);
                color: var(--button-color);
                position: absolute;
                left: 50%;
                top: 1.75em;
                transform: translate(-50%, -50%);
            }

            .history-time {
                font-size: var(--font-size-small);
                padding: 1.1em 0;
            }

            @media (width < 450px) {
                .edit-button {
                    display: none;
                }
            }

            @media (width >= 450px) {
                .list-item.edit-option {
                    display: none;
                }
            }

            @media (max-width: 800px) {
                .save-cancel {
                    padding-bottom: calc(var(--inset-bottom) + 0.5em);
                }
            }
        `,
    ];

    private async _showHistoryEntry(historyIndex: number) {
        if (this._checkHistoryDisabled()) {
            return;
        }

        // Keep the version shown in the dialog even if a sync shifts the history indices.
        const item = this._item!;
        const historyEntry = item.history[historyIndex];
        const shouldRestore = await this._historyEntryDialog.show({
            item,
            vault: this._vault!,
            historyIndex,
        });

        if (shouldRestore && this._item?.id === item.id) {
            app.updateItem(this._item, {
                restoredFrom: historyEntry.updated,
                name: historyEntry.name,
                fields: historyEntry.fields,
                tags: historyEntry.tags,
                auditResults: [],
                lastAudited: undefined,
            });
            await this.clearChanges();
            auditVaults([this._vault!], { updateOnlyItemWithId: this._item!.id });
            this.go(`items/${this.itemId}`, undefined, undefined, true);
        }
    }

    private _endPreview = () => {
        this._preview?.clear();
        this._preview = undefined;
    };

    updated() {
        if (!this.active || !this._preview?.button.isConnected) this._endPreview();
    }

    disconnectedCallback() {
        this._endPreview();
        super.disconnectedCallback();
    }

    private _autofillButton(
        action: ItemAction,
        kind: "login" | "passkey" | "field",
        suggested: boolean,
        account?: string
    ) {
        const field = kind === "field";
        const title = account ? `${action.label} · ${account}` : action.label;
        return keyed(
            action.id,
            html`
                <pl-button
                    class="small ${field ? "slim" : ""} ${suggested ? "primary" : field ? "transparent" : ""}"
                    slot=${field ? "autofill" : nothing}
                    .label=${title}
                    title=${title}
                    @pointerenter=${(event: PointerEvent) => {
                        this._endPreview();
                        if (event.isTrusted && event.pointerType === "mouse" && action.highlight) {
                            this._preview = {
                                button: event.currentTarget as HTMLElement,
                                clear: action.highlight("detail"),
                            };
                        }
                    }}
                    @pointerleave=${this._endPreview}
                    @pointercancel=${this._endPreview}
                    @click=${(event: MouseEvent) => {
                        event.stopPropagation();
                        this._endPreview();
                        action.run(event, "detail");
                    }}
                >
                    ${field
                        ? fieldActionLabel("field", $l("Fill Field"))
                        : html`
                              <pl-icon icon=${kind} class="right-margined"></pl-icon>
                              <div class="ellipsis">
                                  ${action.label}
                                  ${account ? html`<bdi class="block small ellipsis">${account}</bdi>` : nothing}
                              </div>
                          `}
                </pl-button>
            `
        );
    }

    render() {
        if (app.state.locked || !this._item || !this._vault) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout subtle">
                    <pl-icon icon="note" class="enormous regular"></pl-icon>

                    <div>${$l("No item selected.")}</div>
                </div>
            `;
        }

        const vault = this._vault!;
        const actions = this._editing
            ? undefined
            : detailActions(this.activeTabActions, this._item, this._displayedItem, this._fields);

        const attachments = this._item!.attachments || [];
        const history = this._item!.history || [];
        // A full history may have dropped the original version.
        const original = history.length < ITEM_HISTORY_ENTRIES_LIMIT ? history[history.length - 1] ?? this._item : null;
        const renderVersion = (
            version: Pick<VaultItem, "updated" | "updatedBy" | "restoredFrom">,
            label?: string
        ) => html`
            <div class="history-line">
                <pl-icon
                    icon=${version.restoredFrom ? "restore" : version === original ? "add" : "edit"}
                    role="img"
                    aria-label=${version.restoredFrom
                        ? $l("Restored")
                        : version === original
                        ? $l("Created")
                        : $l("Edited")}
                ></pl-icon>
            </div>
            <div class="stretch history-time">
                ${formatDateTime(version.updated)}
                <span class="subtle">(${until(formatDateFromNow(version.updated))})</span>
                ${vault.org
                    ? html`<div class="subtle break-words">${historyByline(vault, version.updatedBy)}</div>`
                    : nothing}
                ${version.restoredFrom
                    ? html`<div class="subtle">${historyRestoreLabel(version.restoredFrom)}</div>`
                    : nothing}
                ${label ? html`<div class="uppercase semibold highlighted">${label}</div>` : nothing}
            </div>
        `;
        const passkeys = orderPasskeys(this._item.passkeys, this._editing ? this._passkeyOrder : undefined).filter(
            (key) => !this._editing || !this._removedPasskeys.has(key.credentialId)
        );
        const isFavorite = app.account!.favorites.has(this.itemId);

        const isExpired = this._isExpired();
        const isEditable = this._isEditable;

        const now = new Date();

        return html`
            <div
                class="fullbleed vertical layout"
                @drop=${this._handleDrop}
                @dragover=${this._handleDragOver}
                @dragleave=${this._handleDragLeave}
            >
                <header class="padded">
                    <div class="start-aligning horizontal layout">
                        <pl-button
                            class="transparent back-button"
                            @click=${() => router.go("items")}
                            ?hidden=${this._editing}
                        >
                            <pl-icon icon="backward"></pl-icon>
                        </pl-button>

                        <pl-input
                            id="nameInput"
                            class="large name-input collapse ${!this._editing ? "transparent" : ""} stretch"
                            .placeholder=${$l("Enter Item Name")}
                            ?readonly=${!this._editing}
                            select-on-focus
                            required
                            style="--input-padding: 0.3em 0.5em 0 0.5em;"
                        >
                            <div
                                class="tiny regular ellipsis"
                                style="margin: 0 0 -1em"
                                slot="above"
                                title=${vault.label}
                            >
                                <div style="display: inline-block; width: 3.3em;" class="wide-only"></div>
                                <div style="display: inline-block; width: 0.5em;" class="narrow-only"></div>
                                ${vaultLabel(vault)}
                            </div>
                            <pl-item-icon
                                .item=${this._item}
                                slot="before"
                                style="margin: -0.7em 0 0 0.3em"
                                class="wide-only large"
                            ></pl-item-icon>
                        </pl-input>

                        <div class="horizontal layout" ?hidden=${this._editing}>
                            <pl-button
                                @click=${() => this._setFavorite(!isFavorite)}
                                class="transparent favorite-button"
                                .label=${$l("Favorite")}
                                .toggled=${isFavorite}
                            >
                                <pl-icon icon="favorite"></pl-icon>
                            </pl-button>

                            <pl-button
                                class="transparent edit-button"
                                @click=${() => this.edit()}
                                ?disabled=${!isEditable}
                                .label=${$l("Edit")}
                            >
                                <pl-icon icon="edit"></pl-icon>
                            </pl-button>
                        </div>

                        <div class="horizontal layout left-margined" ?hidden=${!this._editing}>
                            <pl-button .label=${$l("Field")} class="transparent">
                                <pl-icon icon="add"></pl-icon>
                            </pl-button>

                            <pl-popover hide-on-click alignment="bottom-left" id="addFieldPopover">
                                <div class="field-selector">
                                    <pl-list>
                                        ${[...Object.values(FIELD_DEFS)].map(
                                            (fieldDef) => html`
                                                <div
                                                    class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                                    @click=${() => this._addField(fieldDef)}
                                                >
                                                    <pl-icon icon="${fieldDef.icon}"></pl-icon>
                                                    <div class="ellipsis">${fieldDef.name}</div>
                                                </div>
                                            `
                                        )}
                                        <div
                                            class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                            @click=${() => this.addAttachment()}
                                        >
                                            <pl-icon icon="attachment"></pl-icon>
                                            <div class="ellipsis">${$l("Attachment")}</div>
                                        </div>
                                    </pl-list>
                                </div>
                            </pl-popover>
                        </div>

                        <pl-button .label=${$l("More Options")} class="transparent" ?hidden=${this.isNew}>
                            <pl-icon icon="more"></pl-icon>
                        </pl-button>

                        <pl-popover hide-on-click hide-on-leave alignment="bottom-left">
                            <pl-list>
                                ${this._editing
                                    ? nothing
                                    : html`<div
                                          class="edit-option small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          ?disabled=${!isEditable}
                                          aria-disabled=${!isEditable}
                                          @click=${() => isEditable && this.edit()}
                                      >
                                          <pl-icon icon="edit"></pl-icon>
                                          <div class="ellipsis">${$l("Edit")}</div>
                                      </div>`}
                                <div
                                    class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                    @click=${this._move}
                                >
                                    <pl-icon icon="share"></pl-icon>
                                    <div class="ellipsis">${$l("Move To Vault ...")}</div>
                                </div>
                                <div
                                    class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                    @click=${this._deleteItem}
                                >
                                    <pl-icon icon="delete"></pl-icon>
                                    <div class="ellipsis">${$l("Delete Item")}</div>
                                </div>
                            </pl-list>
                        </pl-popover>
                    </div>
                </header>

                <pl-scroller class="stretch">
                    <div class="vertical layout fill-vertically content">
                        ${actions && (actions.login || actions.passkeys.length)
                            ? html`
                                  <div class="vertically-margined">
                                      <h2 class="section-title section-header">
                                          <pl-icon icon="login" class="inline small light"></pl-icon>
                                          ${$l("Auto Fill")}
                                      </h2>
                                      <div class="autofill-actions border-top">
                                          ${actions.passkeys.map((key) =>
                                              this._autofillButton(
                                                  key,
                                                  "passkey",
                                                  false,
                                                  actions.passkeys.length > 1 ? key.account : undefined
                                              )
                                          )}
                                          ${actions.login
                                              ? this._autofillButton(
                                                    actions.login,
                                                    "login",
                                                    actions.suggested === this._item
                                                )
                                              : nothing}
                                      </div>
                                  </div>
                              `
                            : nothing}

                        <div class="vertically-margined">
                            <h2 class="section-title section-header">
                                <pl-icon icon="tags" class="inline small light"></pl-icon>
                                ${$l("tags")}
                            </h2>

                            <div class="border-top">
                                <pl-tags-input
                                    ?readonly=${!this._editing}
                                    style="margin: 0.6em 0.8em 0.2em;"
                                    ?disabled=${!isEditable}
                                    @edit-tags=${() => this.edit("editTags")}
                                ></pl-tags-input>
                            </div>
                        </div>

                        <div class="fields">
                            <h2 class="section-title section-header">
                                <pl-icon icon="field" class="inline small light"></pl-icon>
                                ${$l("Fields")}
                            </h2>
                            <pl-list class="border-top block">
                                ${repeat(
                                    this._fields,
                                    (field) => field,
                                    (field: Field, index: number) => html`
                                        <pl-field
                                            class="padded list-item"
                                            data-reorder
                                            .moveRow=${this._fields.length > 1
                                                ? (to: number) => {
                                                      this._fields = moveRow(this._fields, index, to);
                                                  }
                                                : undefined}
                                            .field=${field}
                                            .editing=${this._editing}
                                            .autofillFocused=${actions?.focusedField === field}
                                            .auditResults=${this._item?.auditResults.filter(
                                                (auditResult) => auditResult.fieldIndex === index
                                            ) || []}
                                            @copy-clipboard=${() => this._copyToClipboard(this._item!, field)}
                                            @remove=${() => this._removeField(index)}
                                            @generate=${() => this._generateValue(index)}
                                            @get-totp-qr=${() => this._getTotpQR(index)}
                                            @dragstart=${(e: DragEvent) => this._dragstart(e, index)}
                                            @drop=${(e: DragEvent) => this._drop(e)}
                                            @edit=${() => this.edit("editField", index)}
                                        >
                                            ${actions?.fields.has(field)
                                                ? this._autofillButton(
                                                      actions.fields.get(field)!,
                                                      "field",
                                                      actions.suggested === field
                                                  )
                                                : nothing}
                                        </pl-field>
                                    `
                                )}
                            </pl-list>

                            <div class="padded centering horizontal layout" ?hidden=${!this._editing}>
                                <pl-button class="small" @click=${this._addFieldClicked}>
                                    <pl-icon icon="add"></pl-icon>
                                    <div>${$l("Add Field")}</div>
                                </pl-button>
                            </div>
                        </div>

                        ${passkeys.length
                            ? html`
                                  <div class="vertically-margined">
                                      <h2 class="section-title section-header">
                                          <pl-icon icon="passkey" class="inline small light"></pl-icon>
                                          ${passkeys.length === 1 ? $l("Passkey") : $l("Passkeys")}
                                      </h2>
                                      ${repeat(
                                          passkeys,
                                          (passkey) => passkey.credentialId,
                                          (passkey, index) => {
                                              const lastUsed = app.account?.passkeyLastUsed.get(passkey.credentialId);
                                              return html`
                                                  <div
                                                      data-reorder
                                                      class="passkey-row border-top padded horizontal layout"
                                                  >
                                                      <div class="half-margined stretch collapse">
                                                          <div class="field-header">
                                                              <pl-input
                                                                  class="transparent tiny name-input"
                                                                  readonly
                                                                  dir="ltr"
                                                                  .value=${passkey.rpId}
                                                                  title=${passkey.rpId}
                                                              >
                                                                  <div class="spacer" slot="before"></div>
                                                                  <pl-icon icon="web" slot="before"></pl-icon>
                                                              </pl-input>
                                                          </div>
                                                          <div class="passkey-details vertical half-spacing layout">
                                                              <bdi>${passkey.userName}</bdi>
                                                              <div class="small subtle">
                                                                  ${$l("Created")}:
                                                                  <strong title=${formatDateTime(passkey.created)}
                                                                      >${until(
                                                                          formatDateFromNow(passkey.created)
                                                                      )}</strong
                                                                  >
                                                              </div>
                                                              <div class="small subtle">
                                                                  ${$l("Last used")}:
                                                                  <strong
                                                                      title=${lastUsed ? formatDateTime(lastUsed) : ""}
                                                                      >${lastUsed
                                                                          ? until(formatDateFromNow(lastUsed))
                                                                          : $l("Never")}</strong
                                                                  >
                                                              </div>
                                                          </div>
                                                      </div>
                                                      ${this._editing
                                                          ? rowActions(
                                                                $l("Remove passkey"),
                                                                () => this._removePasskey(passkey),
                                                                passkeys.length > 1
                                                                    ? (to: number) => {
                                                                          this._passkeyOrder = moveRow(
                                                                              passkeys,
                                                                              index,
                                                                              to
                                                                          ).map((key) => key.credentialId);
                                                                      }
                                                                    : undefined
                                                            )
                                                          : ""}
                                                  </div>
                                              `;
                                          }
                                      )}
                                  </div>
                              `
                            : ""}

                        <div class="attachments">
                            <h2 class="section-title section-header">
                                <pl-icon icon="attachment" class="inline small light"></pl-icon>
                                ${$l("Attachments")}
                            </h2>

                            <pl-list class="border-top block" ?hidden=${!attachments.length}>
                                ${attachments.map(
                                    (a) => html`
                                        <pl-attachment
                                            .info=${a}
                                            .editing=${this._editing}
                                            class="${this._editing ? "" : "hover click"} list-item"
                                            @click=${() => this._openAttachment(a)}
                                            @delete=${() => this._deleteAttachment(a)}
                                        >
                                        </pl-attachment>
                                    `
                                )}
                            </pl-list>

                            <div
                                class="double-padded centering vertical spacing layout"
                                ?hidden=${attachments.length > 0 && !this._editing}
                            >
                                <pl-button
                                    class="small ${this._isDraggingFileToAttach ? "primary" : ""}"
                                    @click=${() => this.addAttachment()}
                                >
                                    <pl-icon icon="add"></pl-icon>
                                    <div>${$l("Upload Attachment")}</div>
                                </pl-button>
                                <div class="small subtle">${$l("Drag files here to upload")}</div>
                            </div>
                        </div>

                        <div class="expiration">
                            <h2 class="section-title section-header">
                                <pl-icon icon="expired" class="inline small light"></pl-icon>
                                ${$l("Expiration")}
                            </h2>

                            <div class="block" ?hidden=${!Boolean(this._expiresAfter)}>
                                ${this._editing
                                    ? html`
                                          <div
                                              class="small padded centering horizontal layout border-bottom border-top"
                                          >
                                              ${$l("Expire")}
                                              <pl-input
                                                  id="expiresAfter"
                                                  .placeholder=${$l("Days")}
                                                  class="slim margined text-right-aligning"
                                                  type="number"
                                                  pattern="[0-9]*"
                                                  @input=${() => {
                                                      this._expiresAfter = Number.parseInt(
                                                          this._expiresAfterInput.value,
                                                          10
                                                      );
                                                  }}
                                                  .value=${this._expiresAfter?.toString() || ""}
                                                  select-on-focus
                                                  style="width: 4em"
                                              >
                                              </pl-input>
                                              ${$l("days after being updated.")}
                                          </div>

                                          <div
                                              class="double-padded text-centering hover click"
                                              @click=${() => (this._expiresAfter = undefined)}
                                              ?hidden=${!Boolean(this._expiresAfter)}
                                          >
                                              <span class="small subtle">
                                                  <pl-icon class="inline" icon="remove"></pl-icon>
                                                  ${$l("Remove Expiration")}
                                              </span>
                                          </div>
                                      `
                                    : html`
                                          <div
                                              class="double-padded text-centering small border-top ${isExpired
                                                  ? "negative highlighted"
                                                  : ""}"
                                          >
                                              ${this._item.expiresAt && this._item.expiresAt > now
                                                  ? $l("Expires")
                                                  : $l("Expired")}
                                              <strong>
                                                  ${this._item.expiresAt
                                                      ? until(formatDateFromNow(this._item.expiresAt))
                                                      : ""}.
                                              </strong>
                                          </div>
                                      `}
                            </div>

                            <div
                                class="double-padded centering horizontal layout border-top"
                                ?hidden=${Boolean(this._expiresAfter)}
                            >
                                <pl-button class="small" @click=${() => this._addExpiresAfter()}>
                                    <pl-icon icon="add"></pl-icon>
                                    <div>${$l("Add Expiration")}</div>
                                </pl-button>
                            </div>
                        </div>

                        <div class="history">
                            <h2 class="section-title section-header">
                                <pl-icon icon="history" class="inline small light"></pl-icon>
                                ${$l("History")}
                            </h2>

                            <pl-list class="border-top block">
                                <div class="horizontal layout">${renderVersion(this._item, $l("Current Version"))}</div>

                                ${history.map((historyEntry, index) => {
                                    return html`
                                        <div
                                            class="horizontal layout hover click"
                                            @click=${() => this._showHistoryEntry(index)}
                                        >
                                            ${renderVersion(historyEntry)}
                                        </div>
                                    `;
                                })}
                            </pl-list>
                        </div>

                        <div class="stretch">
                            <div class="enormous spacer"></div>
                        </div>
                    </div>
                </pl-scroller>

                <div class="padded spacing evenly stretching horizontal layout save-cancel" ?hidden=${!this._editing}>
                    <pl-button class="primary spacing horizontal layout" @click=${() => this.save()}>
                        <pl-icon icon="check"></pl-icon>
                        <div>${$l("Save")}</div>
                    </pl-button>

                    <pl-button class="transparent spacing horizontal layout" @click=${this.cancelEditing}>
                        <pl-icon icon="cancel"></pl-icon>
                        <div>${$l("Cancel")}</div>
                    </pl-button>
                </div>

                <input type="file" hidden @change=${this._attachFile} />
            </div>
        `;
    }

    async edit(action?: string, actionIndex?: number) {
        this.go(`items/${this.itemId}/edit`, { action, actionIndex: actionIndex?.toString() }, undefined, true);
    }

    async cancelEditing() {
        this.clearChanges();

        if (this.isNew) {
            this.go("items", undefined, true, true);
        } else {
            this.go(`items/${this.itemId}`, undefined, true, true);
        }
    }

    async clearChanges() {
        if (this.isNew) {
            app.deleteItems([this._item!]);
        } else {
            this._itemChanged();
        }
    }

    save() {
        if (!this._nameInput.reportValidity()) {
            return;
        }

        app.updateItem(this._item!, {
            initialSave: this.isNew,
            name: this._nameInput.value,
            passkeyOrder: this._passkeyOrder,
            removePasskeys: this._removedPasskeys,
            fields: [...this._fieldInputs].map((fieldEl: FieldElement) => fieldEl.field),
            tags: this._tagsInput.tags,
            auditResults: [],
            lastAudited: undefined,
            expiresAfter: this._expiresAfter,
        });
        auditVaults([this._vault!], { updateOnlyItemWithId: this._item!.id });
        this.go(`items/${this.itemId}`, undefined, true, true);
    }

    private async _itemChanged() {
        this._passkeyOrder = undefined;
        this._removedPasskeys = new Set();
        if (!this._nameInput) {
            await this.updateComplete;
        }
        if (this._item) {
            this._nameInput.value = this._item.name;
            this._displayedItem = { id: this._item.id, updated: this._item.updated.getTime() };
            this._fields = this._item.fields.map((f) => new Field({ ...f }));
            this._tagsInput.tags = [...this._item.tags];
            this._expiresAfter = this._item.expiresAfter;
        } else {
            this._nameInput && (this._nameInput.value = "");
            this._fields = [];
            this._tagsInput && (this._tagsInput.tags = []);
            this._expiresAfter = undefined;
        }
    }

    private async _removeField(index: number) {
        if (
            await confirm($l("Are you sure you want to remove this field?"), $l("Remove"), $l("Cancel"), {
                title: $l("Remove Field"),
                type: "destructive",
            })
        ) {
            this._fields = this._fields.filter((_, i) => i !== index);
        }
    }

    private async _removePasskey({ credentialId: id, rpId }: Passkey) {
        if (
            await confirm(
                $l(
                    "Delete this passkey from Padloc? To revoke it, also remove it from your account’s security settings on {0}.",
                    rpId
                ),
                $l("Remove"),
                $l("Cancel"),
                { title: $l("Remove passkey"), type: "destructive" }
            )
        ) {
            this._removedPasskeys = new Set([...this._removedPasskeys, id]);
        }
    }

    private async _deleteItem() {
        const message = this._item?.passkeys.length
            ? $l(
                  "Delete this item and all its passkeys? To revoke them, also remove them from the websites where you registered them."
              )
            : $l("Are you sure you want to delete this item?");
        const confirmed = await confirm(message, $l("Delete"), $l("Cancel"), {
            title: $l("Delete Vault Item"),
            type: "destructive",
        });
        if (confirmed) {
            app.deleteItems([this._item!]);
            this._editing = false;
            router.go("items");
        }
    }

    private async _addField(fieldDef: FieldDef) {
        if (fieldDef.type === FieldType.Totp) {
            if (this._checkTotpDisabled()) {
                return;
            }
        } else if (fieldDef.type === FieldType.Note) {
            if (this._checkNotesDisabled()) {
                return;
            }
        }

        this._fields.push(new Field({ name: fieldDef.name, value: "", type: fieldDef.type }));
        this.requestUpdate();
        await this.updateComplete;
        setTimeout(() => this._fieldInputs[this._fields.length - 1].focus(), 100);
    }

    private async _move() {
        if (!app.hasWritePermissions(this._vault!)) {
            return;
        }
        if (this._item!.attachments.length) {
            await alert($l("Items with attachments cannot be moved!"), {
                title: $l("Can’t Move Item"),
                type: "warning",
            });
        } else {
            const movedItems = await this._moveItemsDialog.show([{ item: this._item!, vault: this._vault! }]);
            if (movedItems && movedItems.length) {
                this.go(`items/${movedItems[0].id}`, undefined, true, true);
            }
        }
    }

    private async _generateValue(index: number) {
        const value = await this._generatorDialog.show();
        if (value) {
            this._fields[index] = new Field({ ...this._fields[index], value });
            this.requestUpdate();
        }
    }

    private async _addFileAttachment(file: File) {
        if (this._checkAttachmentsDisabled()) {
            return;
        }

        if (!file) {
            return;
        }

        if (file.size > 5e6) {
            alert($l("The selected file is too large! Only files of up to 5 MB are supported."), {
                title: $l("File Too Large"),
                type: "warning",
            });
            return;
        }

        const att = await this._uploadDialog.show({ item: this.itemId, file });
        if (att) {
            this.requestUpdate();
            await alert($l("File uploaded successfully!"), { type: "success", title: $l("Upload Complete") });
        }
    }

    private async _attachFile() {
        const file = this._fileInput.files![0];
        this._fileInput.value = "";
        this._addFileAttachment(file);
    }

    private async _openAttachment(info: AttachmentInfo) {
        if (this._editing) {
            return;
        }
        await this._attachmentDialog.show({ item: this.itemId, info });
    }

    private async _getTotpQR(index: number): Promise<void> {
        const data = await this._qrDialog.show();
        if (data) {
            try {
                const { secret } = parseURL(data);
                this._fields[index] = new Field({ ...this._fields[index], value: secret });
                this.requestUpdate();
            } catch (e) {
                await alert($l("Invalid Code! Please try again!"), {
                    title: $l("Invalid QR Code"),
                    type: "warning",
                });
                return this._getTotpQR(index);
            }
        }
    }

    private _setFavorite(favorite: boolean) {
        app.toggleFavorite(this.itemId, favorite);
        this.requestUpdate();
    }

    private async _deleteAttachment(a: AttachmentInfo) {
        const confirmed = await confirm(
            $l("Are you sure you want to delete this attachment?"),
            $l("Delete"),
            $l("Cancel"),
            {
                title: $l("Delete Attachment"),
                type: "destructive",
            }
        );
        if (confirmed) {
            await app.deleteAttachment(this.itemId!, a);
            this.requestUpdate();
        }
    }

    private async _handleDrop(event: DragEvent) {
        event.preventDefault();

        this._isDraggingFileToAttach = true;

        if (event.dataTransfer?.items) {
            for (const transferItem of event.dataTransfer.items) {
                // Only handle files
                if (transferItem.kind === "file") {
                    const transferFile = transferItem.getAsFile();
                    if (transferFile) {
                        await this._addFileAttachment(transferFile);
                    }
                }
            }
        } else if (event.dataTransfer?.files) {
            for (const transferFile of event.dataTransfer.files) {
                await this._addFileAttachment(transferFile);
            }
        }

        this._isDraggingFileToAttach = false;
    }

    private async _handleDragOver(event: DragEvent) {
        event.preventDefault();
        this._isDraggingFileToAttach = true;
    }

    private async _handleDragLeave(event: DragEvent) {
        event.preventDefault();
        this._isDraggingFileToAttach = false;
    }

    private _drop(e: DragEvent) {
        e.preventDefault();
        e.stopPropagation();
        return false;
    }

    private _dragstart(event: DragEvent, index: number) {
        this.dispatchEvent(
            new CustomEvent("field-dragged", {
                detail: { item: this._item, index, event },
                bubbles: true,
                composed: true,
            })
        );
    }
}

function moveRow<T>(items: T[], from: number, to: number) {
    const result = items.slice();
    result.splice(to, 0, ...result.splice(from, 1));
    return result;
}
