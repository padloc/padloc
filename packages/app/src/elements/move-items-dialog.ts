import { vaultOption } from "./select-options";
import { Vault } from "@padloc/core/src/vault";
import { VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { checkFeatureDisabled } from "../lib/provisioning";
import { app } from "../globals";
import { Select } from "./select";
import { Dialog } from "./dialog";
import { Button } from "./button";
import { customElement, property, query } from "lit/decorators.js";
import { html } from "lit";
import { alert } from "../lib/dialog";

@customElement("pl-move-items-dialog")
export class MoveItemsDialog extends Dialog<{ vault: Vault; item: VaultItem }[], VaultItem[]> {
    @property({ attribute: false })
    items: { vault: Vault; item: VaultItem }[] = [];

    @property({ attribute: false })
    vaults: Vault[] = [];

    @query("#vaultSelect")
    private _vaultSelect: Select<Vault>;

    @query("#enterButton")
    private _enterButton: Button;

    static styles = [...Dialog.styles];

    renderContent() {
        const itemsDescription =
            this.items.length === 1 ? `'${this.items[0].item.name}'` : $l("{0} Items", this.items.length.toString());

        return html`
            ${this.renderHeader($l("Move {0} To", itemsDescription), "share")}
            <div class="dialog-body">
                <div class="padded spacing vertical layout">
                    <div class="padded subtle text-centering" ?hidden=${!!this.vaults.length}>
                        ${$l("No target vaults available!")}
                    </div>

                    <pl-select
                        id="vaultSelect"
                        .options=${this.vaults.map((vault) => vaultOption(vault, "write"))}
                        .label=${$l("Vault")}
                        ?hidden=${!this.vaults.length}
                    >
                    </pl-select>
                </div>
            </div>
            <footer class="dialog-actions horizontal evenly stretching spacing layout">
                <pl-button @click=${this._enter} class="primary" ?disabled=${!this.vaults.length} id="enterButton">
                    ${this.items.length === 1 ? $l("Move Item") : $l("Move Items")}
                </pl-button>
                <pl-button class="transparent" @click=${this.dismiss}> ${$l("Cancel")} </pl-button>
            </footer>
        `;
    }

    private async _enter() {
        const target = this._vaultSelect.value;
        if (
            !target ||
            (this.items.some(({ item }) => item.passkeys.length) && checkFeatureDisabled(app.getPasskeyFeature(target)))
        )
            return;
        this._enterButton.start();
        try {
            let start = Date.now();
            const moved = await app.moveItems(
                this.items.map((i) => i.item),
                target
            );
            console.log("done moving items", Date.now() - start);
            this._enterButton.success();
            this.done(moved);
        } catch (e) {
            alert(e.message, { title: $l("Couldn’t Move Items"), type: "warning" });
            this._enterButton.fail();
        }
    }

    async show(items: { vault: Vault; item: VaultItem }[]) {
        this.items = items;
        const sourceVaults = this.items.reduce((sv, i) => sv.add(i.vault), new Set<Vault>());
        this.vaults =
            sourceVaults.size === 1
                ? app.vaults.filter((v) => app.isEditable(v) && v !== sourceVaults.values().next().value)
                : app.vaults.filter((v) => app.isEditable(v));
        await this.updateComplete;
        this._vaultSelect.value = this.vaults[0];
        return super.show();
    }
}
