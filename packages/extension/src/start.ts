import { css, html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { Start } from "@padloc/app/src/elements/start";
import { viewButton } from "./sidebar";

@customElement("pl-start")
export class ExtensionStart extends Start {
    static styles = [
        ...Start.styles,
        css`
            button {
                position: absolute;
                top: var(--spacing);
                right: var(--spacing);
                z-index: 1;
                display: grid;
                place-items: center;
                border: 0;
                background: transparent;
                border-radius: var(--button-border-radius);
                color: var(--color-foreground);
                cursor: pointer;
                font: inherit;
                width: 2.75em;
                height: 2.75em;
            }

            button:hover {
                background: var(--color-shade-1);
            }
        `,
    ];

    render() {
        return html`
            ${super.render()} ${this.active && (!this.app.account || this.state.locked) ? viewButton() : nothing}
        `;
    }
}
