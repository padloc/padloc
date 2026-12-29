import { keyed } from "lit-html/directives/keyed.js";
import { nothing } from "lit";
import { rowActions, rowActionStyles } from "./row-actions";
import { Field, FieldType, FIELD_DEFS, AuditResult, AuditType } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { mixins, shared } from "../styles";
import "./icon";
import { Input } from "./input";
import { Textarea } from "./textarea";
import "./input";
import "./textarea";
import "./totp";
import "./button";
import { Drawer } from "./drawer";
import { customElement, property, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";
import { generatePassphrase } from "@padloc/core/src/diceware";
import { randomString, charSets, wait } from "@padloc/core/src/util";
import { app } from "../globals";
import { fieldHover } from "../lib/hover-reveal";
import { descriptionForAudit, iconForAudit, titleTextForAudit } from "../lib/audit";
import "./popover";
import "./rich-input";
import "./rich-content";
import { RichInput } from "./rich-input";
import { singleton } from "../lib/singleton";
import { NoteDialog } from "./note-dialog";

export const fieldHeaderStyles = css`
    .field-header {
        --input-padding: 0.3em;
        margin: 0.2em 0;
        color: var(--item-view-field-name-color, var(--color-highlight));
        ${mixins.fontWeightWithIcon(css`var(--item-view-field-name-weight, 400)`)}
    }

    .field-header .name-input {
        text-transform: uppercase;
        background: transparent;
    }
`;

interface DrawerAction {
    id?: string;
    icon: string;
    label: string;
    title?: string;
    primary?: boolean;
    action: (value: string, event: MouseEvent) => void;
    preview?: (event: PointerEvent) => void;
    clear?: () => void;
}

function drawerButton(action: DrawerAction, value: string) {
    return keyed(
        action.id,
        html`<pl-button
            class="small slim ${action.primary ? "primary" : "transparent"}"
            title=${action.title ?? nothing}
            .label=${action.title || action.label}
            @click=${(event: MouseEvent) => action.action(value, event)}
            @pointerenter=${action.preview ?? nothing}
            @pointerleave=${action.clear ?? nothing}
            @pointercancel=${action.clear ?? nothing}
        >
            <div class="half-spacing center-aligning horizontal layout">
                <pl-icon icon=${action.icon}></pl-icon>
                <div>${action.label}</div>
            </div>
        </pl-button>`
    );
}

@customElement("pl-field")
export class FieldElement extends LitElement {
    @property({ type: Boolean })
    editing: boolean = false;

    @property({ attribute: false })
    field: Field;

    @property({ attribute: false })
    actionFocused = false;

    @property({ attribute: false })
    extraAction?: DrawerAction;

    @property({ attribute: false })
    moveRow?: (to: number) => void;

    @property({ attribute: false })
    auditResults: AuditResult[] = [];

    @state()
    private _masked: boolean = false;

    @state()
    private _hoverRevealed = false;

    @state()
    private _suggestions: string[] | null = null;

    @state()
    private _existingUsernames: string[] = [];

    @query(".name-input")
    private _nameInput: Input;

    @query(".value-input")
    private _valueInput: Input | Textarea;

    @state()
    private _hovered = false;

    @state()
    private _drawerFocused = false;

    @singleton("pl-note-dialog")
    private _noteDialog: NoteDialog;

    private get _fieldDef() {
        return FIELD_DEFS[this.field.type] || FIELD_DEFS.text;
    }

    private get _fieldActions() {
        const actions: DrawerAction[] = [...(this._fieldDef.actions || [])];

        if (this.field.type === FieldType.Note) {
            actions.push({
                icon: "expand",
                label: $l("Expand"),
                action: () => this._editNoteFullscreen(),
            });
        } else {
            actions.push({
                icon: "copy",
                label: $l("Copy"),
                action: () => this.dispatchEvent(new CustomEvent("copy-clipboard")),
            });
        }

        actions.push({
            icon: "edit",
            label: $l("Edit"),
            action: () => this.dispatchEvent(new CustomEvent("edit")),
        });

        if (this._fieldDef.mask && !app.settings.unmaskFieldsOnHover) {
            actions.unshift({
                icon: this._masked ? "show" : "hide",
                label: this._masked ? "show" : "hide",
                action: () => (this._masked = !this._masked),
            });
        }

        if (this.extraAction && !this.editing) actions.unshift(this.extraAction);
        return actions;
    }

    focus() {
        if (this.editing) {
            const inputToFocus = this._nameInput.value ? this._valueInput : this._nameInput;
            inputToFocus.focus();
        } else {
            super.focus();
        }
    }

    updated(changes: Map<string, any>) {
        if (changes.has("field")) {
            this._fieldChanged();
        }

        if (changes.has("editing")) {
            this._editingChanged();
        }
    }

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener("mouseenter", this._mouseenter);
        this.addEventListener("mouseleave", this._mouseleave);
    }

    disconnectedCallback() {
        fieldHover.end(this);
        this.removeEventListener("mouseenter", this._mouseenter);
        this.removeEventListener("mouseleave", this._mouseleave);
        super.disconnectedCallback();
    }

    willUpdate(changes: Map<string, unknown>) {
        if (changes.has("field") || changes.has("editing")) {
            fieldHover.end(this);
            this._masked = this._fieldDef.mask;
        }
    }

    private _fieldChanged() {
        const usernames = new Map<string, number>();
        usernames.set(app.account!.email, 1);
        for (const vault of app.vaults) {
            for (const item of vault.items) {
                for (const field of item.fields) {
                    if (field.type === FieldType.Username && field.value) {
                        usernames.set(field.value, (usernames.get(field.value) || 0) + 1);
                    }
                }
            }
        }
        this._existingUsernames = [...usernames.entries()].sort(([, a], [, b]) => b - a).map(([key]) => key);
    }

    private _editingChanged() {
        if (!this.editing) {
            this.setAttribute("draggable", "true");
        } else {
            this.removeAttribute("draggable");
        }
    }

    private _mouseenter = (event: MouseEvent) => {
        this._hovered = true;
        if (event.isTrusted && !this.editing && this._fieldDef.mask && app.settings.unmaskFieldsOnHover) {
            void fieldHover.start(this, (visible) => (this._hoverRevealed = visible));
        }
    };

    private _mouseleave = () => {
        this._hovered = false;
        fieldHover.end(this);
    };

    private async _updateSuggestions() {
        switch (this.field.type) {
            case FieldType.Username:
                const value = this._valueInput?.value || "";
                this._suggestions = this._existingUsernames.filter((val) => val.startsWith(value) && val !== value);
                break;
            case FieldType.Password:
                this._suggestions = this._valueInput?.value
                    ? []
                    : [await randomString(16, charSets.alphanum), await generatePassphrase()];
                break;
            case FieldType.Url:
                const url = app.state.context.browser?.url;
                const origin = url && new URL(url).origin;
                const host = url && new URL(url).host;
                this._suggestions = !this._valueInput?.value && url && origin ? [origin, url, `*.${host}`] : [];
                break;
            default:
                this._suggestions = null;
        }
    }

    private async _expandSuggestions() {
        await this._updateSuggestions();
        const drawer = this._valueInput.querySelector("pl-drawer") as Drawer;
        drawer && (drawer.collapsed = false);
    }

    private _collapseSuggestions() {
        window.setTimeout(() => {
            const drawer = this._valueInput?.querySelector("pl-drawer") as Drawer;
            drawer && (drawer.collapsed = true);
        }, 50);
    }

    private async _editNoteFullscreen() {
        const value = await this._noteDialog.show(this.field.value);
        if (typeof value === "string" && value !== this.field.value) {
            if (!this.editing) {
                this.dispatchEvent(new CustomEvent("edit"));
                await wait(100);
                await this.updateComplete;
            }
            this._valueInput.value = this.field.value = value;
        }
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

            :host(.dragging) {
                opacity: 0.999;
            }

            .value-input,
            .value-display {
                line-height: 1.4em;
            }

            .field-value[data-sensitive] {
                visibility: var(--sensitive-field-visibility, inherit);
            }

            .value-input {
                --input-padding: 0.3em 0.8em 0.3em 0.4em;
                margin-bottom: 0.3em;
            }

            .value-display {
                display: block;
                margin: 0 0.4em 0.4em 1.5em;
                user-select: text;
                cursor: text;
            }

            pre.value-display {
                white-space: pre-wrap;
                overflow-wrap: break-word;
            }

            .value-display.small {
                margin-left: 1.8em;
            }

            :host([draggable]),
            :host([draggable]) .name-input {
                cursor: grab;
            }

            :host([draggable]):active {
                cursor: grabbing;
            }

            .drawer pl-button {
                min-width: 7em;
            }

            :host(.dragging) pl-drawer {
                display: none;
            }
        `,
    ];

    private _renderDisplayValue() {
        const masked = this._masked && !this._hoverRevealed;
        const format = this._fieldDef.format || ((value: string, _masked: boolean) => value);
        if (!this.field.value) {
            return html`<pre class="subtle value-display mono">[${$l("empty")}]</pre>`;
        }
        switch (this.field.type) {
            case "password":
            case "pin":
                return html` <pre class="value-display mono">${format(this.field.value, masked)}</pre> `;
            case "totp":
                return html` <pl-totp class="mono value-display" .secret=${this.field.value}></pl-totp> `;
            case "note":
                return html` <pl-rich-content
                    class="small value-display"
                    type="markdown"
                    .content=${this.field.value}
                ></pl-rich-content>`;
            default:
                return html` <pre class="value-display">${format(this.field.value, masked)}</pre> `;
        }
    }

    private _renderEditValue() {
        switch (this.field.type) {
            case "text":
                return html`
                    <pl-textarea
                        .placeholder=${$l("Enter text")}
                        class="value-input"
                        autosize
                        .value=${this.field.value}
                        @input=${() => (this.field.value = this._valueInput.value)}
                    ></pl-textarea>
                `;

            case "note":
                return html`
                    <pl-rich-input
                        class="small value-input"
                        @input=${(e: Event) => (this.field.value = (e.target! as RichInput).value)}
                        .value=${this.field.value}
                        @toggle-fullscreen=${this._editNoteFullscreen}
                    >
                    </pl-rich-input>
                `;

            case "totp":
                return html`
                    <pl-input
                        class="value-input mono"
                        .placeholder=${$l("Enter Secret")}
                        type="text"
                        @input=${() => (this.field.value = this._valueInput.value)}
                        @focus=${this._expandSuggestions}
                        @blur=${this._collapseSuggestions}
                        .value=${this.field.value}
                    >
                        <pl-button
                            class="small transparent slim"
                            slot="after"
                            @click=${() => this.dispatchEvent(new CustomEvent("get-totp-qr"))}
                        >
                            <pl-icon icon="qrcode"></pl-icon>
                        </pl-button>
                        ${!this.field.value
                            ? html`
                                  <pl-drawer slot="below" collapsed>
                                      <div class="horizontal layout">
                                          <pl-button
                                              class="tiny skinny transparent"
                                              @click=${() => this.dispatchEvent(new CustomEvent("get-totp-qr"))}
                                          >
                                              <pl-icon icon="qrcode" class="right-margined"></pl-icon>
                                              ${$l("Scan QR Code")}
                                          </pl-button>
                                      </div>
                                  </pl-drawer>
                              `
                            : ""}
                    </pl-input>
                `;
            case "password":
                return html`
                    <pl-input
                        class="value-input mono"
                        .placeholder=${$l("Enter Password")}
                        type="text"
                        @input=${() => {
                            this.field.value = this._valueInput.value;
                            this._updateSuggestions();
                        }}
                        .value=${this.field.value}
                        @focus=${this._expandSuggestions}
                        @blur=${this._collapseSuggestions}
                        select-on-focus
                    >
                        <pl-button
                            class="small transparent slim"
                            slot="after"
                            @click=${() => this.dispatchEvent(new CustomEvent("generate"))}
                        >
                            <pl-icon icon="generate"></pl-icon>
                        </pl-button>
                        ${this._suggestions
                            ? html`
                                  <pl-drawer slot="below" collapsed>
                                      <div class="scrolling hide-scrollbar">
                                          <div class="horizontal layout">
                                              ${this._suggestions.map(
                                                  (suggestion) => html`
                                                      <pl-button
                                                          class="tiny skinny transparent"
                                                          @click=${() => {
                                                              this._valueInput.value = this.field.value = suggestion;
                                                              this._collapseSuggestions();
                                                          }}
                                                      >
                                                          <pl-icon icon="suggestion" class="right-margined"></pl-icon>
                                                          ${suggestion}
                                                      </pl-button>
                                                  `
                                              )}
                                          </div>
                                      </div>
                                  </pl-drawer>
                              `
                            : ""}
                    </pl-input>
                `;

            default:
                let inputType: string;
                switch (this.field.type) {
                    case "email":
                    case "url":
                    case "date":
                    case "month":
                        inputType = this.field.type;
                        break;
                    case "pin":
                    case "credit":
                        inputType = "number";
                        break;
                    case "phone":
                        inputType = "tel";
                        break;
                    default:
                        inputType = "text";
                }
                return html`
                    <pl-input
                        class="value-input"
                        .placeholder=${$l("Enter Value Here")}
                        .type=${inputType}
                        .pattern=${this._fieldDef.pattern.toString()}
                        @input=${() => {
                            this.field.value = this._valueInput.value;
                            this._updateSuggestions();
                        }}
                        .value=${this.field.value}
                        @focus=${this._expandSuggestions}
                        @blur=${this._collapseSuggestions}
                        select-on-focus
                    >
                        ${this._suggestions
                            ? html`
                                  <pl-drawer slot="below" collapsed>
                                      <div class="scrolling hide-scrollbar">
                                          <div class="horizontal layout">
                                              ${this._suggestions.map(
                                                  (suggestion) => html`
                                                      <pl-button
                                                          class="tiny skinny transparent"
                                                          @click=${() => {
                                                              this._valueInput.value = this.field.value = suggestion;
                                                              this._collapseSuggestions();
                                                          }}
                                                      >
                                                          <pl-icon icon="suggestion" class="right-margined"></pl-icon>
                                                          ${suggestion}
                                                      </pl-button>
                                                  `
                                              )}
                                          </div>
                                      </div>
                                  </pl-drawer>
                              `
                            : ""}
                    </pl-input>
                `;
        }
    }

    render() {
        return html`
            <div class="horizontal layout">
                <div class="half-margined collapse stretch">
                    <div class="field-header">
                        <pl-input
                            class="transparent tiny name-input"
                            placeholder="${this.editing ? $l("Enter Field Name") : $l("Unnamed")}"
                            .value=${this.field.name}
                            @input=${() => (this.field.name = this._nameInput.value)}
                            ?readonly=${!this.editing}
                        >
                            <div class="spacer" slot="before"></div>
                            <pl-icon icon="${this._fieldDef.icon}" slot="before"></pl-icon>
                            ${Object.values(AuditType).map((type) =>
                                this.auditResults.some((res) => res.type == type)
                                    ? html`
                                          <pl-icon
                                              icon="${iconForAudit(type)}"
                                              slot="after"
                                              class="negative highlighted right-margined"
                                              title=${titleTextForAudit(type)}
                                              style="cursor: help;"
                                          ></pl-icon>
                                          <pl-popover
                                              trigger="hover"
                                              class="double-padded max-width-20em"
                                              style="text-transform: none; color: var(--color-foreground); pointer-events: none;"
                                              slot="after"
                                          >
                                              <div class="large bold">
                                                  <pl-icon icon="${iconForAudit(type)}" class="inline"></pl-icon>
                                                  ${titleTextForAudit(type)}
                                              </div>
                                              <div class="top-margined">${descriptionForAudit(type)}</div>
                                          </pl-popover>
                                      `
                                    : ""
                            )}
                        </pl-input>
                    </div>

                    <div
                        class="field-value"
                        ?data-sensitive=${(this.editing && this.field.type === FieldType.Totp) ||
                        (this._fieldDef.mask && (this.editing || !this._masked))}
                    >
                        ${this.editing ? this._renderEditValue() : this._renderDisplayValue()}
                    </div>
                </div>

                ${this.editing
                    ? rowActions($l("Remove Field"), () => this.dispatchEvent(new CustomEvent("remove")), this.moveRow)
                    : ""}
            </div>

            <pl-drawer
                class="drawer"
                .collapsed=${this.editing || !(this.actionFocused || this._hovered || this._drawerFocused)}
                @focusin=${() => (this._drawerFocused = true)}
                @focusout=${() => (this._drawerFocused = false)}
            >
                <div class="end-justifying horizontal wrapping layout">
                    ${this._fieldActions.map((action) => drawerButton(action, this.field.value))}
                </div>
            </pl-drawer>
        `;
    }
}
