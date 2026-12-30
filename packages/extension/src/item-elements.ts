import { html } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import { AttachmentDialog } from "@padloc/app/src/elements/attachment-dialog";
import { CreateItemDialog } from "@padloc/app/src/elements/create-item-dialog";
import { ItemsView } from "@padloc/app/src/elements/items";
import type { ExtensionItemsFilter, ExtensionItemsList } from "./items-list";
import type { ExtensionItemView } from "./item-view";
import type { ItemSuggestions } from "./autofill/item-actions";
import { FieldType, ITEM_TEMPLATES, type ItemTemplate } from "@padloc/core/src/item";
import type { Vault } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import { activeTabOrigin } from "./active-tab";

@customElement("pl-items")
export class ExtensionItemsView extends ItemsView {
    declare filter?: ExtensionItemsFilter;
    protected declare _list: ExtensionItemsList;

    protected async _prepareDrag() {
        // Keep focus on the page when showing suggestions.
        if (!this.filter?.suggested) await super._prepareDrag();
    }

    @property({ attribute: false })
    suggestions?: ItemSuggestions;

    @query("pl-item-view")
    private _detail: ExtensionItemView;

    protected _getFilter(params: Record<string, string>) {
        return { ...super._getFilter(params), suggested: params.host === "true" };
    }

    updated(changes: Map<string, unknown>): Promise<void> {
        // Routing skips inactive views, so clear the children on the way out.
        const suggestions = this.active ? this.suggestions : undefined;
        this._list.suggestions = suggestions;
        this._detail.itemActions = suggestions?.actions;
        return super.updated(changes);
    }
}

@customElement("pl-create-item-dialog")
export class ExtensionCreateItemDialog extends CreateItemDialog {
    show(vault?: Vault) {
        this._templates = activeTabOrigin ? [this._siteTemplate(activeTabOrigin), ...ITEM_TEMPLATES] : ITEM_TEMPLATES;
        return super.show(vault);
    }

    private _siteTemplate(origin: string): ItemTemplate {
        const hostname = new URL(origin).hostname.replace(/^www\./, "");
        const domain = hostname.split(".").slice(-2).join(".");
        const name = domain.charAt(0).toUpperCase() + domain.slice(1);
        const website = ITEM_TEMPLATES[0];
        return {
            ...website,
            name,
            toString: () => name || $l("Current Tab"),
            fields: website.fields.map((field) => (field.type === FieldType.Url ? { ...field, value: origin } : field)),
        };
    }
}

@customElement("pl-attachment-dialog")
export class ExtensionAttachmentDialog extends AttachmentDialog {
    // MV3 blocks object-src. Preview only the local blob created by the attachment dialog.
    protected _renderPdf(url: string, name: string) {
        return html`<iframe class="content preview pdf stretch" title=${name} src=${url} style="border: 0"></iframe>`;
    }
}
