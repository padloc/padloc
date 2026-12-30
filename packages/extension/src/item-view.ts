import { css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { keyed } from "lit-html/directives/keyed.js";
import { FieldElement } from "@padloc/app/src/elements/field";
import { ItemView } from "@padloc/app/src/elements/item-view";
import {
    ActionPreview,
    actionTitle,
    type ItemAction,
    type ItemActions,
    type ItemSuggestions,
} from "./autofill/item-actions";
import type { VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { activeTabOrigin } from "./active-tab";
import { detailActions } from "./autofill/list";

function autofillButton(
    preview: ActionPreview,
    action: ItemAction,
    kind: "login" | "passkey" | "field",
    suggested: boolean,
    account?: string
) {
    const title = actionTitle(action, account);
    const field = kind === "field";
    return keyed(
        action.id,
        html`<pl-button
            class="small ${field ? "slim" : ""} ${suggested ? "primary" : field ? "transparent" : ""}"
            .label=${title}
            title=${title}
            @pointerenter=${(event: PointerEvent) => preview.start(event, action)}
            @pointerleave=${preview.clear}
            @pointercancel=${preview.clear}
            @click=${(event: MouseEvent) => preview.run(event, action)}
        >
            ${field
                ? html`<div class="half-spacing center-aligning horizontal layout">
                      <pl-icon icon="field"></pl-icon>
                      <div>${$l("Fill Field")}</div>
                  </div>`
                : html`<pl-icon icon=${kind} class="right-margined"></pl-icon>
                      <div class="ellipsis">
                          ${action.label}
                          ${account ? html`<bdi class="block small ellipsis">${account}</bdi>` : nothing}
                      </div>`}
        </pl-button>`
    );
}

@customElement("pl-field")
export class ExtensionField extends FieldElement {
    @property({ attribute: false })
    fill?: { action: ItemAction; preview: ActionPreview; focused: boolean; suggested: boolean };

    protected _urlSuggestions() {
        return activeTabOrigin ? [activeTabOrigin, `*.${new URL(activeTabOrigin).host}`] : [];
    }

    protected get _drawerExpanded() {
        return super._drawerExpanded || !!this.fill?.focused;
    }

    protected _renderFieldActions() {
        const fill = !this.editing && this.fill;
        return html`
            ${fill ? autofillButton(fill.preview, fill.action, "field", fill.suggested) : nothing}
            ${super._renderFieldActions()}
        `;
    }

    updated(changes: Map<string, unknown>) {
        super.updated(changes);
        // A replaced field button can disappear after its parent has updated.
        const previous = changes.get("fill") as ExtensionField["fill"];
        previous?.preview.check();
    }
}

@customElement("pl-item-view")
export class ExtensionItemView extends ItemView {
    @property({ attribute: false })
    itemActions?: ItemSuggestions["actions"];

    protected declare _fieldInputs: ExtensionField[];
    private _displayedItem?: { id: string; updated: number };
    private _actions?: ItemActions;
    private readonly _preview = new ActionPreview("detail");

    static styles = [
        ...ItemView.styles,
        css`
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
        `,
    ];

    handleRoute(...args: Parameters<ItemView["handleRoute"]>) {
        this._preview.clear();
        this._displayedItem = undefined;
        return super.handleRoute(...args);
    }

    protected _copyFields(item: VaultItem) {
        this._displayedItem = { id: item.id, updated: item.updated.getTime() };
        return super._copyFields(item);
    }

    protected willUpdate() {
        const item = this.active && !this.state.locked && !this._editing && this._item;
        this._actions = item ? detailActions(this.itemActions, item, this._displayedItem, this._fields) : undefined;
    }

    updated() {
        const actions = this._actions;
        for (const input of this._fieldInputs) {
            const action = actions?.fields.get(input.field);
            input.fill = action
                ? {
                      action,
                      preview: this._preview,
                      focused: actions?.focusedField === input.field,
                      suggested: actions?.suggested === input.field,
                  }
                : undefined;
        }
        this._preview.check(!!actions);
    }

    disconnectedCallback() {
        this._preview.clear();
        super.disconnectedCallback();
    }

    protected _renderItemActions() {
        const actions = this._actions;
        if (!actions || (!actions.login && !actions.passkeys.length)) return nothing;
        return html`
            <div class="vertically-margined">
                <h2 class="section-title section-header">
                    <pl-icon icon="login" class="inline small light"></pl-icon>
                    ${$l("Auto Fill")}
                </h2>
                <div class="autofill-actions border-top">
                    ${actions.passkeys.map((key) =>
                        autofillButton(
                            this._preview,
                            key,
                            "passkey",
                            false,
                            actions.passkeys.length > 1 ? key.account : undefined
                        )
                    )}
                    ${actions.login
                        ? autofillButton(this._preview, actions.login, "login", actions.suggested === this._item)
                        : nothing}
                </div>
            </div>
        `;
    }
}
