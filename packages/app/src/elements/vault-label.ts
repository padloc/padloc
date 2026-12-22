import { Vault } from "@padloc/core/src/vault";
import { html } from "lit";

export function vaultLabel(vault: Vault) {
    return html`${vault.org
            ? html`<span class="company-name">${vault.org.name}</span><span class="subtle"> / </span>`
            : ""}<span class="subtle">${vault.name}</span>`;
}
