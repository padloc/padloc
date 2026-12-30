import { View } from "./view";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import type { ItemSuggestions } from "../lib/item-autofill";
import { ItemsList, ItemsFilter } from "./items-list";
import "./item-view";
import { customElement, property, query } from "lit/decorators.js";
import { PaneSplit } from "./pane-split";
import { html } from "lit";
import { wait } from "@padloc/core/src/util";
import { translate as $l } from "@padloc/locale/src/translate";
import { AuditType } from "@padloc/core/src/item";

@customElement("pl-items")
export class ItemsView extends Routing(StateMixin(View)) {
    routePattern = /^items(?:\/([^\/]+))?/;

    @property()
    selected: string | null = null;

    @property({ attribute: false })
    filter?: ItemsFilter;

    @property({ attribute: false })
    suggestions?: ItemSuggestions;

    @query("pl-items-list")
    private _list: ItemsList;

    get selecting() {
        return !!this._list?.multiSelect;
    }

    private _split = new PaneSplit(this, "itemListWidthPercent");

    async handleRoute(
        [id]: [string],
        { vault, tag, favorites, attachments, passkeys, recent, host, search, report }: { [prop: string]: string }
    ) {
        this.filter = {
            vault,
            tag,
            favorites: favorites === "true",
            attachments: attachments === "true",
            passkeys: passkeys === "true",
            recent: recent === "true",
            host: host === "true",
            report: report as AuditType,
        };
        this.selected = id;

        if (this.active) {
            if (search) {
                this._list?.search(search, false);
            } else {
                this._list?.cancelSearch();
            }
        }

        // WEIRD workaround for a bug that caused problems with drag & drop on fields within the list
        // directly after unlocking the app (appears only in Chrome).
        // Somehow the page seems to enter a strange state where drag & drop events are not handled properly;
        // Focusing a text field seems to resolve that state for some reason
        if (this.active && !this.filter.host) {
            await this.updateComplete;
            await wait(100);
            const workaroundInput = this.renderRoot.querySelector("#workaroundInput") as HTMLInputElement;
            workaroundInput?.focus();
            await wait(100);
            workaroundInput?.blur();
        }
    }

    async updated(changes: Map<string, unknown>) {
        // WEIRD workaround for a bug that caused problems with drag & drop on fields within the list
        // directly after unlocking the app (appears only in Chrome).
        // Somehow the page seems to enter a strange state where drag & drop events are not handled properly;
        // Focusing a text field seems to resolve that state for some reason
        if (changes.has("active") && this.active && !this.filter?.host) {
            await wait(100);
            const workaroundInput = this.renderRoot.querySelector("#workaroundInput") as HTMLInputElement;
            workaroundInput?.focus();
            await wait(100);
            workaroundInput?.blur();
        }
    }

    search() {
        this._list.search();
    }

    resetList() {
        if (this.selecting) this._list.cancelMultiSelect();
        if (this.active) this._list?.cancelSearch();
    }

    render() {
        // Inactive views skip updates, so release the previous suggestions as the view closes.
        const suggestions = this.active ? this.suggestions : undefined;
        return html`
            <div style="--list-width: ${this._split.width}%" class="fullbleed pane resizable layout ${
            !!this.selected ? "open" : ""
        }">
                <pl-items-list .suggestions=${suggestions} .selected=${this.selected || ""} .filter=${
            this.filter
        }></pl-items-list>

                ${this._split.gutter($l("Vaults & Items"))}
                <pl-item-view .itemActions=${suggestions?.actions}></pl-item-view>
            </div>

            <input id="workaroundInput" inputmode="none" style="position: absolute; z-index: -1; opacity: 0;"></input>
        `;
    }
}
