import { optionRow } from "@padloc/app/src/elements/select-options";
import "@padloc/app/src/elements/drawer";
import "@padloc/app/src/elements/input";
import "@padloc/app/src/elements/item-icon";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, nothing, TemplateResult } from "lit";

export const credentialStyles = css`
    .site,
    .account {
        overflow-wrap: anywhere;
        unicode-bidi: isolate;
    }
`;

export function credentialPrompt(prompt: string, site: string, account?: string) {
    return html`
        <div class="horizontally-margined vertical spacing layout">
            <div>${prompt}</div>
            <div class="small subtle bottom-margined vertical half-spacing layout">
                <div class="horizontal half-spacing center-aligning layout">
                    <pl-icon icon="web"></pl-icon>
                    <bdi class="site stretch" dir="ltr">${site}</bdi>
                </div>
                ${account
                    ? html`<div class="horizontal half-spacing center-aligning layout">
                          <pl-icon icon="user"></pl-icon>
                          <bdi class="account stretch" dir="auto">${account}</bdi>
                      </div>`
                    : nothing}
            </div>
        </div>
    `;
}

export function itemOption<T>(value: T, name: string, description?: string, icon?: string, favicon?: string) {
    return {
        value,
        label: [name, description].filter(Boolean).join(" · "),
        content: optionRow(
            html`<pl-item-icon
                style="align-self: flex-start"
                aria-hidden="true"
                icon=${icon || "web"}
                favicon=${favicon || nothing}
            ></pl-item-icon>`,
            name,
            description
        ),
    };
}

export function createItemOption<T>(value: T) {
    const label = $l("Create New Item");
    return { value, label, content: optionRow("add", label) };
}

export function newItemFields(show: boolean, name: string, busy = false, vaultSelector?: TemplateResult) {
    return html`<pl-drawer ?collapsed=${!show} ?inert=${!show}>
        <div style="padding-top: var(--spacing)">
            <pl-input
                id="itemName"
                .label=${$l("Name")}
                .placeholder=${$l("Enter Item Name")}
                .value=${name}
                required
                pattern=".*\\S.*"
                ?disabled=${busy}
            ></pl-input>
            ${vaultSelector}
        </div>
    </pl-drawer>`;
}
