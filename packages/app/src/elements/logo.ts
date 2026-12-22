import { css, html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import LogoDraw from "!!raw-loader!assets/logo-draw.svg";
import LogoLight from "assets/logo-light.svg";
import LogoDark from "assets/logo-dark.svg";
import { StateMixin } from "../mixins/state";

@customElement("pl-logo")
export class Logo extends StateMixin(LitElement) {
    @property({ type: Boolean, reflect: true })
    draw: boolean = false;

    static styles = [
        css`
            :host {
                position: relative;
                display: block;
            }

            svg,
            img {
                width: 100%;
                height: 100%;
                object-fit: contain;
            }
        `,
    ];
    render() {
        if (this.draw) {
            // Inline the bundled logo so each visible form gets its own animation timeline.
            return html`${unsafeHTML(LogoDraw)}`;
        }
        return html`<img src="${this.theme === "dark" ? LogoDark : LogoLight}" />`;
    }
}
