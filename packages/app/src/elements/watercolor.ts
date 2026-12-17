import { css, html, LitElement } from "lit";
import { customElement } from "lit/decorators.js";

@customElement("pl-watercolor")
export class Watercolor extends LitElement {
    static styles = css`
        :host {
            position: absolute;
            inset: 0;
            overflow: hidden;
            pointer-events: none;
            z-index: -1;
            background: var(--app-backdrop-background);
            --pigment: var(--panel-violet, var(--phone-bloom, none));
            --origin-x: 30%;
            --origin-y: -15%;
            --strength: 0.31;
        }

        :host([start]) {
            background: var(--start-background);
            --pigment: var(--start-violet);
            --origin-x: 49%;
            --origin-y: -6%;
            --strength: 0.22;
        }

        .pigment {
            position: absolute;
            inset: 0;
            background: var(--pigment);
            opacity: var(--violet-boost, 0);
            mix-blend-mode: screen;
            filter: brightness(1.7) saturate(0.48) hue-rotate(-12deg);
        }

        .trail {
            position: absolute;
            inset: 0;
            background: var(--ribbon) no-repeat;
            background-size: 118% 78%;
            mix-blend-mode: var(--ribbon-blend, multiply);
            filter: var(--ribbon-filter, invert(0)) saturate(0.76) blur(0.8px);
            opacity: var(--strength);
            -webkit-mask-image: var(--fade);
            mask-image: var(--fade);
        }

        .orange {
            --fade: radial-gradient(ellipse 52% 62% at 8% 32%, black 6%, transparent 93%);
        }

        .aqua {
            background-position: right bottom;
            --fade: radial-gradient(ellipse 50% 65% at 91% 73%, black 12%, transparent 95%);
        }

        .violet {
            left: var(--origin-x);
            top: var(--origin-y);
            width: 52%;
            height: 43%;
            background-position: right bottom;
            background-size: 188% 100%;
            filter: var(--ribbon-filter, invert(0)) hue-rotate(97deg) saturate(0.72) blur(0.6px);
            opacity: 0.265;
            transform: rotate(12deg);
            --fade: radial-gradient(ellipse 52% 56% at 50% 50%, black 42%, transparent 99%);
        }

        .curl {
            left: calc(var(--origin-x) + 1%);
            top: calc(var(--origin-y) + 11%);
            width: 35%;
            height: 37%;
            background-size: 169% 100%;
            opacity: 0.24;
            transform: rotate(-5deg);
            --fade: radial-gradient(ellipse 52% 56% at 45% 59%, black 40%, transparent 99%);
        }

        @media (max-width: 700px) {
            :host {
                --origin-y: -13%;
            }

            :host([start]) {
                --origin-y: -1%;
            }

            .orange {
                background-size: 172% 37%;
                background-position: left 15% top -3em;
            }

            .aqua {
                top: 61%;
                background-size: 155% 90%;
                background-position: right 0 bottom -1em;
                --fade: radial-gradient(ellipse 84% 78% at 66% 66%, black 25%, transparent 92%);
            }

            .violet {
                width: 86%;
                height: 27%;
                left: 29%;
                transform: rotate(-17deg);
            }

            .curl {
                width: 67%;
                height: 20%;
                left: 28%;
                top: calc(var(--origin-y) + 10%);
                transform: rotate(-10deg);
            }
        }
    `;

    render() {
        return html`
            <div class="trail orange"></div>
            <div class="trail violet"></div>
            <div class="pigment"></div>
            <div class="trail violet curl"></div>
            <div class="trail aqua"></div>
        `;
    }
}
