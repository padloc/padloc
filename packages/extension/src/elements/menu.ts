import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, nothing } from "lit";
import { property } from "lit/decorators.js";
import { Menu } from "@padloc/app/src/elements/menu";
import type { ItemSuggestions } from "../lib/autofill/item-actions";
import "@padloc/app/src/elements/item-icon";
import { viewButton } from "./view-button";

export class ExtensionMenu extends Menu {
    @property({ attribute: false })
    suggestionSummary?: ItemSuggestions["summary"];

    static styles = [
        ...Menu.styles,
        css`
            .menu-footer-action {
                margin-inline-start: auto;
            }
        `,
    ];

    protected _renderMenuItems(count: typeof this.app.count) {
        const selected = this.selected === "items" && this.router.params.host === "true";
        const site = this.suggestionSummary;
        return html`
            ${!this.state.locked
                ? html`
                      <div
                          class="menu-item"
                          role="link"
                          @click=${() => this._goTo("items", { host: "true" })}
                          aria-selected=${selected}
                      >
                          <pl-item-icon icon="web" .favicon=${site?.favicon}></pl-item-icon>
                          <div class="stretch ellipsis">
                              ${site?.title.replace(/^www\./, "").replace(/:\d+$/, "") || $l("Current Tab")}
                          </div>
                          <div class="small subtle">${site?.count ?? 0}</div>
                      </div>
                  `
                : nothing}
            ${super._renderMenuItems(count, selected ? "host" : this.selected)}
        `;
    }

    protected _renderFooterAction() {
        return viewButton(true);
    }
}
