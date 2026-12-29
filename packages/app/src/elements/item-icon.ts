import "./site-icon";
import { faviconForUrl, itemIcon } from "../lib/item-icon";
import type { VaultItem } from "@padloc/core/src/item";
import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { app } from "../globals";

export function matchingSiteIcon(matchedUrl?: string) {
    const favicon =
        app.settings.favicons && matchedUrl === app.state.context.browser?.url ? faviconForUrl(matchedUrl) : undefined;
    return html`<pl-item-icon icon="web" .favicon=${favicon}></pl-item-icon>`;
}

@customElement("pl-item-icon")
export class ItemIcon extends LitElement {
    @state()
    item: VaultItem;

    // Native selectedcontent clones attributes but not JavaScript properties.
    @property()
    icon?: string;

    @property()
    favicon?: string;

    @property({ type: Boolean })
    disableFavicon = false;

    static styles = css`
        :host {
            display: flex;
        }
    `;

    render() {
        const saved = this.item && itemIcon(this.item, !this.disableFavicon && app.settings.favicons);
        return html`<pl-site-icon
            .icon=${this.icon || saved?.icon || "web"}
            .favicon=${saved ? saved.favicon : this.favicon}
        ></pl-site-icon>`;
    }
}
