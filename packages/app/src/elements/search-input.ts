import { translate as $l } from "@padloc/locale/src/translate";
import { css, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Input } from "./input";
import "./button";
import "./icon";

@customElement("pl-search-input")
export class SearchInput extends Input {
    type = "search";

    @property({ type: Boolean })
    cancellable = false;

    constructor() {
        super();
        this.addEventListener("input", () => this.requestUpdate());
        this.addEventListener("escape", () => this._cancel());
    }

    private _cancel() {
        if (this.cancellable) {
            this.dispatchEvent(new CustomEvent("cancel"));
        } else {
            this.value = "";
            this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            this.focus();
        }
    }

    static styles = [
        ...Input.styles,
        css`
            :host {
                --input-border-radius: 2em;
                --input-padding: 0.5em;
            }

            .search-icon pl-icon {
                font-size: 1.25em;
            }

            .search-icon {
                display: flex;
                justify-content: center;
                width: 1.95em;
                margin-left: calc(var(--spacing) - var(--input-border-width));
            }
        `,
    ];

    protected _renderBefore() {
        return html`<span class="search-icon subtle" aria-hidden="true"><pl-icon icon="search"></pl-icon></span>`;
    }

    protected _renderAfter() {
        return html`<pl-button
            class="transparent round slim right-half-margined"
            .label=${this.cancellable ? $l("Cancel") : $l("Clear search")}
            ?hidden=${!this.cancellable && !this.value}
            @mousedown=${(event: MouseEvent) => event.preventDefault()}
            @click=${this._cancel}
        >
            <pl-icon icon="cancel"></pl-icon>
        </pl-button>`;
    }
}
