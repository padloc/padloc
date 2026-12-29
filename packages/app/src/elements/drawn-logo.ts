import { css, html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import logo from "!!raw-loader!assets/logo-draw.svg";

// Each instance owns the animation timeline of the bundled, static SVG.
@customElement("pl-drawn-logo")
export class DrawnLogo extends LitElement {
    static styles = css`
        :host,
        svg {
            display: block;
            width: 100%;
            height: 100%;
        }
    `;

    render() {
        return html`${unsafeHTML(logo)}`;
    }
}
