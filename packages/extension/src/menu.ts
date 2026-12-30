import { css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Menu } from "@padloc/app/src/elements/menu";
import type { ItemSuggestions } from "./autofill/item-actions";
import "@padloc/app/src/elements/item-icon";
import { viewButton } from "./sidebar";

@customElement("pl-menu")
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
            ${site?.count && !this.state.locked
                ? html`
                      <div
                          class="menu-item"
                          role="link"
                          @click=${() => this._goTo("items", { host: "true" })}
                          aria-selected=${selected}
                      >
                          <pl-item-icon icon="web" .favicon=${site.favicon}></pl-item-icon>
                          <div class="stretch ellipsis">${site.title.replace(/^www\./, "").replace(/:\d+$/, "")}</div>
                          <div class="small subtle">${site.count}</div>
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
