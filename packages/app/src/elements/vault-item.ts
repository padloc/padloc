import { orgRowStyles } from "./org-row-styles";
import { translate as $l } from "@padloc/locale/src/translate";
import { Org } from "@padloc/core/src/org";
import { VaultID } from "@padloc/core/src/vault";
import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { shared } from "../styles";
import "./icon";

@customElement("pl-vault-item")
export class VaultItem extends LitElement {
    @property({ attribute: false })
    vault: { id: VaultID; name: string };

    @property({ attribute: false })
    org: Org;

    @property({ type: Boolean })
    hideCounts = false;

    static styles = [shared, orgRowStyles];

    @property({ attribute: false })
    itemCount?: number;

    private _renderCounts() {
        const people = this.org.getAccessors(this.vault);
        const writers = people.filter((member) => this.org.canWrite(this.vault, member)).length;
        return html`<div class="small row-details">
            <span
                ><pl-icon class="inline" icon="note" role="img" aria-label=${$l("Items")}></pl-icon> ${this.itemCount ??
                "—"}</span
            >
            <span style="color: var(--access-read-color)"
                ><pl-icon class="inline" icon="show" role="img" aria-label=${$l("Read")}></pl-icon> ${people.length -
                writers}</span
            >
            <span style="color: var(--access-write-color)"
                ><pl-icon class="inline" icon="edit" role="img" aria-label=${$l("Write")}></pl-icon> ${writers}</span
            >
        </div>`;
    }

    render() {
        return html`
            <div class="horizontal spacing center-aligning ${this.hideCounts ? "horizontally-half-padded" : ""} layout">
                <pl-icon class="large" icon="vault"></pl-icon>

                <div class="stretch collapse">
                    <div class="semibold ellipsis">${this.vault.name}</div>

                    ${this.hideCounts ? null : this._renderCounts()}
                </div>
            </div>
        `;
    }
}
