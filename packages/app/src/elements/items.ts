import { View } from "./view";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { ItemsList, ItemsFilter } from "./items-list";
import { property, query } from "lit/decorators.js";
import { PaneSplit } from "./pane-split";
import { html } from "lit";
import { wait } from "@padloc/core/src/util";
import { translate as $l } from "@padloc/locale/src/translate";
import { AuditType } from "@padloc/core/src/item";

export class ItemsView extends Routing(StateMixin(View)) {
    routePattern = /^items(?:\/([^\/]+))?/;

    @property()
    selected: string | null = null;

    @property({ attribute: false })
    filter?: ItemsFilter;

    @query("pl-items-list")
    protected _list: ItemsList;

    get selecting() {
        return !!this._list?.multiSelect;
    }

    private _split: PaneSplit = new PaneSplit(this, "itemListWidthPercent");

    protected _getFilter({
        vault,
        tag,
        favorites,
        attachments,
        passkeys,
        recent,
        report,
    }: Record<string, string>): ItemsFilter {
        return {
            vault,
            tag,
            favorites: favorites === "true",
            attachments: attachments === "true",
            passkeys: passkeys === "true",
            recent: recent === "true",
            report: report as AuditType,
        };
    }

    async handleRoute([id]: [string], params: Record<string, string>) {
        const { search } = params;
        this.filter = this._getFilter(params);
        this.selected = id;

        if (this.active) {
            if (search) {
                this._list?.search(search, false);
            } else {
                this._list?.cancelSearch();
            }
            await this.updateComplete;
            await this._prepareDrag();
        }
    }

    async updated(changes: Map<string, unknown>) {
        if (changes.has("active") && this.active) await this._prepareDrag();
    }

    // Chrome sometimes ignores field drags directly after unlock until an input has been focused.
    protected async _prepareDrag() {
        await wait(100);
        const input = this.renderRoot.querySelector<HTMLInputElement>("#workaroundInput");
        input?.focus();
        await wait(100);
        input?.blur();
    }

    search() {
        this._list.search();
    }

    resetList() {
        if (this.selecting) this._list.cancelMultiSelect();
        if (this.active) this._list?.cancelSearch();
    }

    render() {
        return html`
            <div style="--list-width: ${this._split.width}%" class="fullbleed pane resizable layout ${
            !!this.selected ? "open" : ""
        }">
                <pl-items-list .selected=${this.selected || ""} .filter=${this.filter}></pl-items-list>

                ${this._split.gutter($l("Vaults & Items"))}
                <pl-item-view></pl-item-view>
            </div>

            <input id="workaroundInput" inputmode="none" style="position: absolute; z-index: -1; opacity: 0;"></input>
        `;
    }
}
