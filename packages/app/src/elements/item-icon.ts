import "./icon";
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

    @state()
    private _icon: string;

    @state()
    private _favIcon?: string;

    static styles = [
        css`
            :host {
                display: flex;
                border-radius: 0.25em;
                overflow: hidden;
            }

            img {
                width: 1.3em;
                height: 1.3em;
                filter: var(--favicon-filter, none);
            }
        `,
    ];

    async updated(changes: Map<string, unknown>) {
        if (changes.has("favicon")) this._favIcon = this.favicon;
        if (!changes.has("item") && !changes.has("disableFavicon")) {
            return;
        }

        const item = this.item;
        if (!item) {
            return;
        }

        const { icon, favicon } = itemIcon(item, !this.disableFavicon && app.settings.favicons);
        this._icon = icon;
        this._favIcon = favicon;
    }

    render() {
        return html`
            ${this._favIcon
                ? html`
                      <img
                          alt=""
                          referrerpolicy="no-referrer"
                          .src=${this._favIcon}
                          @error=${() => (this._favIcon = undefined)}
                      />
                  `
                : html` <pl-icon .icon=${this.icon || this._icon}></pl-icon> `}
        `;
    }
}
