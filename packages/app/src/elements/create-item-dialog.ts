import { optionRow, vaultOption } from "./select-options";
import { Vault } from "@padloc/core/src/vault";
import { VaultItem, Field, ItemTemplate, ITEM_TEMPLATES, FieldType } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { app, router } from "../globals";
import { Select } from "./select";
import { Dialog } from "./dialog";
import "./button";
import { query, state } from "lit/decorators.js";
import { css, html } from "lit";
import { checkFeatureDisabled } from "../lib/provisioning";

export class CreateItemDialog extends Dialog<Vault, VaultItem> {
    @query("#vaultSelect")
    private _vaultSelect: Select<Vault>;

    @state()
    private _vault: Vault | null = null;

    @state()
    protected _templates: readonly ItemTemplate[] = ITEM_TEMPLATES;

    @state()
    private _template = this._templates[0];

    private get _org() {
        return this._vault?.org && app.getOrg(this._vault.org.id);
    }

    readonly preventDismiss = true;

    static styles = [
        ...Dialog.styles,
        css`
            :host {
                --pl-dialog-max-width: 26em;
            }
        `,
    ];

    renderContent() {
        return html`
            ${this.renderHeader($l("New Vault Item"), "add")}
            <div class="dialog-body">
                <div class="padded vertical double-spacing layout">
                    <pl-select
                        id="vaultSelect"
                        class="top-half-margined"
                        .label=${$l("Select Vault")}
                        .options=${app.vaults.map((vault) => vaultOption(vault, "write"))}
                        @change=${this._vaultSelected}
                    ></pl-select>

                    <pl-select
                        id="itemTypeSelect"
                        .label=${$l("Item Type")}
                        .options=${this._templates.map((template) => {
                            const label = template.toString();
                            return { value: template, label, content: optionRow(template.icon, label) };
                        })}
                        .value=${this._template}
                        @change=${this._selectTemplate}
                    ></pl-select>
                </div>
            </div>
            <footer class="dialog-actions horizontal evenly stretching spacing layout">
                <pl-button @click=${() => this._enter()} class="primary" ?disabled=${!this._vault}
                    >${$l("Create")}</pl-button
                >

                <pl-button class="transparent" @click=${() => this.done()}>${$l("Cancel")}</pl-button>
            </footer>
        `;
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

    private _vaultSelected() {
        this._vault = this._vaultSelect.value;
        this._template = this._templates[0];
    }

    private _selectTemplate(event: Event) {
        const select = event.currentTarget as Select<ItemTemplate>;
        const template = select.value;
        if (
            !template ||
            (template.attachment && this._checkAttachmentsDisabled()) ||
            (template.fields.some((field) => field.type === FieldType.Note) && this._checkNotesDisabled()) ||
            (template.fields.some((field) => field.type === FieldType.Totp) && this._checkTotpDisabled())
        ) {
            select.value = this._template;
            return;
        }

        this._template = template;
    }

    private async _enter() {
        const vault = this._vault;

        if (!vault) {
            return;
        }

        const item = await app.createItem({
            name: this._template.name || "",
            vault,
            icon: this._template.icon,
            fields: this._template.fields.map((f) => new Field({ ...f, value: f.value || "" })),
        });
        this.done(item);

        const params = { ...router.params } as any;
        if (this._template.attachment) {
            params.action = "addAttachment";
        }
        router.go(`items/${item.id}/new`, params);
    }

    async show(vault: Vault = app.mainVault!) {
        await this.updateComplete;
        this._vault = this._vaultSelect.value = app.isEditable(vault) ? vault : null;
        this._template = this._templates[0];
        return super.show();
    }
}
