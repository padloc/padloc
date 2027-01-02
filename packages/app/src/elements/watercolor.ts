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
            background: var(--watercolor-background, var(--app-backdrop-background));
        }

        :host([start]) {
            background: var(--start-background);
        }

        :host([start])::after {
            content: "";
            position: absolute;
            inset: 0;
            background: var(--wash);
            opacity: 0.6;
        }

        .bloom {
            position: absolute;
            aspect-ratio: 1;
            background-size: contain;
            background-repeat: no-repeat;
        }

        .orange {
            background-image: var(--orange);
            width: 24em;
            left: calc(50% - 13em);
            top: 18%;
            translate: -50% -18%;
            --delay: 1.18s;
        }

        .aqua {
            background-image: var(--aqua);
            width: 21em;
            left: calc(50% + 13em);
            bottom: 13%;
            translate: -50% 13%;
            --delay: 1.56s;
        }

        .violet {
            background-image: var(--violet);
            width: 12em;
            left: calc(50% + 11em);
            top: 20%;
            translate: -50% -20%;
            --delay: 1.75s;
        }

        @media (max-width: 800px) {
            .violet {
                width: 9em;
                left: calc(50% + 4em);
                top: 15%;
                translate: -50% -15%;
            }
        }

        :host([quick]) .orange {
            --delay: 0s;
        }

        :host([quick]) .aqua {
            --delay: 0.07s;
        }

        :host([quick]) .violet {
            --delay: 0.14s;
        }

        :host([compact]) .orange {
            width: 58%;
            left: 10%;
            top: 3%;
            --delay: 0.15s;
        }

        :host([compact]) .aqua {
            width: 53%;
            left: 91%;
            bottom: -7%;
            --delay: 0.29s;
        }

        :host([compact]) .violet {
            width: 33%;
            left: 68%;
            top: -8%;
            --delay: 0.42s;
        }

        :host(:not([start])) .pigment {
            position: absolute;
            inset: 0;
            background: var(--panel-violet, var(--phone-bloom, none));
        }

        .pigment {
            --alpha: var(--violet-boost, 0);
            opacity: var(--alpha);
            mix-blend-mode: screen;
            filter: brightness(1.7) saturate(0.48) hue-rotate(-12deg);
        }

        :host([start]) .pigment {
            z-index: 1;
        }

        @media (prefers-reduced-motion: no-preference) {
            :host([animate]) .bloom {
                mask: radial-gradient(circle, black 36%, transparent 51%) center / 190% 190% no-repeat;
                animation: spread 2.6s cubic-bezier(0.15, 0.55, 0.24, 1) var(--delay) both;
            }

            :host([animate][quick]) .bloom {
                animation-duration: 0.6s;
            }

            :host([animate][compact]) .bloom {
                animation-duration: 1.15s;
            }
        }

        @keyframes spread {
            from {
                mask-size: 1% 1%;
                opacity: 0;
                transform: scale(0.7);
            }
            55% {
                opacity: var(--alpha, 1);
            }
            to {
                mask-size: 190% 190%;
                transform: scale(1);
            }
        }
    `;

    render() {
        if (!this.hasAttribute("start")) {
            return html`<div class="pigment"></div>`;
        }

        return html`
            <div class="bloom violet"></div>
            <div class="bloom aqua"></div>
            <div class="bloom orange"></div>
            <div class="bloom violet pigment"></div>
        `;
    }
}
