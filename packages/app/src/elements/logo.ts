import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import logo from "!!raw-loader!assets/logo-draw.svg";

@customElement("pl-logo")
export class Logo extends LitElement {
    @property({ type: Boolean, reflect: true })
    draw: boolean = false;

    static styles = [
        css`
            :host {
                position: relative;
                display: block;
            }

            svg {
                display: block;
                width: 100%;
                height: 100%;
            }

            /* Show the complete wordmark without the SVG's animated stroke masks. */
            :host(:not([draw])) svg * {
                mask: none;
                animation: none !important;
            }
        `,
    ];
    render() {
        // Inline the bundled SVG so each instance inherits its color and owns its animation.
        return html`${unsafeHTML(logo)}`;
    }
}
