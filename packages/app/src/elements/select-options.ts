import { Vault } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import { html, nothing, TemplateResult } from "lit";
import { app } from "../globals";

export function optionRow(
    icon: string | TemplateResult,
    name: string,
    description?: string,
    badge?: number | string,
    orgName?: string
) {
    return html`
        <span class="option-row stretch spacing center-aligning horizontal layout">
            ${typeof icon === "string" ? html`<pl-icon icon=${icon} aria-hidden="true"></pl-icon>` : icon}
            <span class="stretch vertical layout">
                ${orgName ? html`<span class="small regular company-name ellipsis">${orgName}</span>` : nothing}
                <span class="ellipsis">${name}</span>
                ${description ? html`<span class="small subtle ellipsis">${description}</span>` : nothing}
            </span>
            ${badge === undefined
                ? nothing
                : html`<span class="small subtle rounded bg-dark horizontally-half-padded">${badge}</span>`}
        </span>
    `;
}

export function vaultOption(vault: Vault, mode: "write" | "export") {
    const disabled = mode === "write" && !app.isEditable(vault);
    const badge = mode === "export" ? vault.items.size : disabled ? $l("Read-only") : undefined;
    return {
        value: vault,
        disabled,
        label: badge === undefined ? vault.toString() : `${vault} (${badge})`,
        content: optionRow(vault.org ? "org" : "vault", vault.name, undefined, badge, vault.org?.name),
    };
}
