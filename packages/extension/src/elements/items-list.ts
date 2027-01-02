import { css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { keyed } from "lit-html/directives/keyed.js";
import { ItemsList, VaultItemListItem, type ItemsFilter, type ListItem } from "@padloc/app/src/elements/items-list";
import { fieldHover } from "@padloc/app/src/lib/hover-reveal";
import type { Field } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { ActionPreviewController } from "../controllers/action-preview";
import {
    actionTitle,
    type FillTarget,
    type ItemAction,
    type ItemSuggestions,
    type ItemActions,
} from "../lib/autofill/item-actions";

export class ExtensionVaultItemListItem extends VaultItemListItem {
    @property({ type: Boolean, attribute: "show-suggestions", reflect: true })
    showSuggestions = false;

    @property({ attribute: false })
    actions?: ItemActions;

    @property({ attribute: false })
    highlighted?: FillTarget;

    @property({ attribute: false })
    previewFill?: (field?: FillTarget) => void;

    static styles = [
        ...VaultItemListItem.styles,
        css`
            :host([show-suggestions]) .item-fields .item-field {
                min-width: min(9em, 60%);
            }

            :host([show-suggestions]) .item-fields .login-action {
                flex: 0 0 auto;
                min-width: 0;
                max-width: 43%;
                border: 0;
                background: transparent;
                color: var(--button-primary-color);
                font-weight: var(--button-primary-font-weight);
            }

            .login-action .item-field-label {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: var(--spacing);
                padding-inline: 0.7em;
            }

            .login-action pl-icon {
                flex: none;
            }
        `,
    ];

    private readonly _actionPreview = new ActionPreviewController(this, () => this.showSuggestions);

    private _startPreview(event: PointerEvent, field: FillTarget, action?: ItemAction) {
        if (!this.showSuggestions) return;
        this.previewFill?.(field);
        this._actionPreview.start(event, action);
    }

    protected _startHover(event: PointerEvent, field: Field) {
        this._startPreview(event, field, this.actions?.fields.get(field));
        super._startHover(event, field);
    }

    protected _endHover(event?: PointerEvent) {
        this._actionPreview.clear();
        super._endHover(event);
        // A recycled row must not clear the highlight in another row.
        if (event && this.showSuggestions) this.previewFill?.();
    }

    updated(changes: Map<string, unknown>) {
        super.updated(changes);
        if (this.showSuggestions && this.showFields && (changes.has("highlighted") || changes.has("item"))) {
            const target = this._scroller.querySelector<HTMLElement>("[data-highlighted]");
            if (target) {
                const { offsetLeft: left, offsetWidth: width } = target;
                const { clientWidth, scrollLeft } = this._scroller;
                const inset = 25;
                if (left < scrollLeft + inset) this._scroller.scrollLeft = left - inset;
                else if (left + width > scrollLeft + clientWidth - inset)
                    this._scroller.scrollLeft = left + width + inset - clientWidth;
            }
        }
    }

    protected _renderFields() {
        if (!this.showSuggestions) return super._renderFields();
        const { item } = this;
        const login = this.actions?.login;
        const passkeys = this.actions?.passkeys || [];
        const renderAction = (action: ItemAction, target: FillTarget, account?: string) => {
            const passkey = target !== item;
            const icon = passkey ? "passkey" : "login";
            const highlighted = this.highlighted === target;
            const title = actionTitle(action, account);
            return keyed(
                action.id,
                html`<button
                    type="button"
                    class="item-field login-action hover click"
                    ?data-highlighted=${highlighted}
                    title=${title}
                    aria-label=${[title, item.name].filter(Boolean).join(" · ")}
                    @pointerenter=${(e: PointerEvent) => this._startPreview(e, target, action)}
                    @pointerleave=${this._endHover}
                    @pointercancel=${this._endHover}
                    @focus=${() => this.previewFill?.(target)}
                    @blur=${() => this.previewFill?.()}
                    @keydown=${(e: KeyboardEvent) => e.stopPropagation()}
                    @click=${(e: MouseEvent) => {
                        fieldHover.end(this);
                        this._actionPreview.run(e, action);
                    }}
                >
                    ${highlighted ? this._flag(icon, passkey ? $l("Sign In") : $l("Fill")) : nothing}
                    <span class="item-field-label">
                        <pl-icon icon=${icon} class="inline"></pl-icon>
                        <span class="ellipsis"
                            >${action.label}
                            ${account && passkeys.length > 1
                                ? html`<bdi class="block small ellipsis">${account}</bdi>`
                                : nothing}
                        </span>
                    </span>
                </button>`
            );
        };
        return super._renderFields(html`
            ${passkeys.map((key) => renderAction(key, key, key.account))} ${login ? renderAction(login, item) : nothing}
        `);
    }

    protected _renderField(field: Field, index: number, canHover: boolean) {
        const action = this.actions?.fields.get(field);
        if (!this.showSuggestions || !action) return super._renderField(field, index, canHover);

        // Replace the target if a suggestion expires during a press. Releasing
        // the pointer must never turn a fill into a copy or a different fill.
        const highlighted = this.highlighted === field;
        return html`${keyed(
            action.id,
            html`
                <div
                    class="item-field hover click"
                    ?data-highlighted=${highlighted}
                    role="button"
                    tabindex="0"
                    aria-label=${[action.label, field.name, this.item.name].filter(Boolean).join(" · ")}
                    title=${action.label}
                    @focus=${() => this.previewFill?.(field)}
                    @blur=${() => this.previewFill?.()}
                    @keydown=${(event: KeyboardEvent) => {
                        if (![" ", "Enter"].includes(event.key)) return;
                        event.stopPropagation();
                        event.preventDefault();
                        if (!event.repeat) this._actionPreview.run(event, action);
                    }}
                    @pointerenter=${(event: PointerEvent) => this._startHover(event, field)}
                    @pointerleave=${this._endHover}
                    @pointercancel=${this._endHover}
                    @click=${(event: MouseEvent) => {
                        fieldHover.end(this);
                        this._actionPreview.run(event, action);
                    }}
                    draggable="true"
                    @dragstart=${(event: DragEvent) => this._dragFieldStart(index, event)}
                >
                    ${highlighted ? this._flag("field", $l("Fill")) : nothing} ${this._renderFieldValue(field)}
                </div>
            `
        )}`;
    }
}

export interface ExtensionItemsFilter extends ItemsFilter {
    suggested?: boolean;
}

export class ExtensionItemsList extends ItemsList {
    declare filter?: ExtensionItemsFilter;

    @property({ attribute: false })
    suggestions?: ItemSuggestions;

    @state()
    private _previewField?: FillTarget;

    @state()
    private _suggestionDismissed = false;

    private get _showSuggestions() {
        return !!this.filter?.suggested && !this._filterShowing && !this.multiSelect;
    }

    private get _actions() {
        return this._showSuggestions ? this.suggestions?.actions : undefined;
    }

    private get _suggestedField() {
        const rows = this._actions;
        if (!rows) return;
        let fallback: FillTarget | undefined;
        for (const { item } of this._listItems) {
            const suggested = rows.get(item)?.suggested;
            if (suggested === item) return item;
            fallback ??= suggested;
        }
        return fallback;
    }

    private _preview = (field?: FillTarget) => {
        if (!this._actions) return;
        if (field && field !== this._suggestedField) this._suggestionDismissed = true;
        this._previewField = field;
    };

    updated(changes: Map<string, unknown>) {
        super.updated(changes);
        // Rebinding the same list after sync must not revive a dismissed suggestion.
        if (!this._actions) {
            this._previewField = undefined;
            this._suggestionDismissed = false;
        }
        if (this.filter?.suggested && changes.has("suggestions") && !changes.has("filter")) {
            // Changing focus updates actions directly. Rebuild the virtual list
            // only when the matching items or vaults actually change.
            const before = (changes.get("suggestions") as ItemSuggestions | undefined)?.items;
            const after = this.suggestions?.items;
            if (
                !before ||
                !after ||
                before.length !== after.length ||
                after.some(({ item, vault }, i) => item !== before[i].item || vault !== before[i].vault)
            )
                this.stateChanged();
        }
    }

    protected _getItems(): ListItem[] {
        if (!this.filter?.suggested || this._filterInput?.value) return super._getItems();
        if (this.state.locked || !this.suggestions) return [];
        return [...this.suggestions.items];
    }

    protected _placeholder() {
        return this.filter?.suggested && !this._filterShowing
            ? { icon: "web", text: $l("No matching accounts") }
            : super._placeholder();
    }

    protected _heading() {
        if (!this.filter?.suggested) return super._heading();
        const site = this.suggestions?.summary;
        return {
            title: site?.title || $l("Current Tab"),
            superTitle: "",
            icon: html`<pl-item-icon icon="web" .favicon=${site?.favicon}></pl-item-icon>`,
        };
    }

    protected _renderList() {
        const show = this._showSuggestions;
        const actions = this._actions;
        const highlighted = this._previewField ?? (this._suggestionDismissed ? undefined : this._suggestedField);
        return super._renderList(
            {
                interactive: show,
                showFields: show || this.app.settings.showItemListFields,
                configure: (row) => {
                    if (!(row instanceof ExtensionVaultItemListItem)) return;
                    row.showSuggestions = show;
                    row.actions = actions?.get(row.item);
                    row.highlighted = highlighted;
                    row.previewFill = show ? this._preview : undefined;
                },
            },
            [actions, highlighted]
        );
    }
}
