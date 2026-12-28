import { styleMap } from "lit/directives/style-map.js";
import { hotp } from "@padloc/core/src/otp";
import { base32ToBytes } from "@padloc/core/src/encoding";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import "./icon";
import { customElement, property, state } from "lit/decorators.js";
import { css, html, LitElement, svg } from "lit";

@customElement("pl-totp")
export class TOTPElement extends LitElement {
    @property()
    secret: string = "";

    @property({ type: Number })
    interval = 30;

    @property()
    token = "";

    @state()
    private _error = "";

    @state()
    private _age = 0;

    private _counter = -1;
    private _updateTimeout = -1;

    get currentToken() {
        return this._counter === Math.floor(Date.now() / 1000 / this.interval) ? this.token : "";
    }

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                visibility: var(--totp-visibility, inherit);
                align-items: center;
                user-select: text;
                -webkit-user-select: text;
                font: inherit;
                white-space: normal !important;
            }

            .countdown {
                width: 1em;
                height: 1em;
                margin-left: 0.7em;
                border-radius: 100%;
            }

            .countdown circle {
                transform-origin: center center;
                transform: rotate(-90deg);
                fill: none;
                stroke: currentColor;
                stroke-width: 8;
                stroke-dasharray: 25;
                transition: stroke-dashoffset 1s linear;
            }

            .countdown circle.bg {
                opacity: 0.2;
            }

            .error {
                color: var(--color-negative);
            }
        `,
    ];

    protected willUpdate(changes: Map<string, any>) {
        if (changes.has("secret") || changes.has("interval")) {
            this._counter = -1;
            this.token = "";
            this._error = "";
            this._update();
        }
    }

    private async _update() {
        window.clearTimeout(this._updateTimeout);

        const { secret, interval } = this;
        if (!secret) {
            this._age = 0;
            return;
        }

        const counter = Math.floor(Date.now() / 1000 / interval);
        if (counter !== this._counter) {
            // A recycled row may have changed fields while the token was being generated.
            const current = () => this.isConnected && secret === this.secret && interval === this.interval;
            try {
                const token = await hotp(base32ToBytes(secret), counter);
                if (!current()) return;
                this.token = token;
                this._error = "";
            } catch (e) {
                if (!current()) return;
                this.token = "";
                this._error = $l("Invalid Code");
                this._age = 0;
                return;
            }
            this._counter = counter;
        }

        this._age = ((Date.now() / 1000) % this.interval) / this.interval;

        this._updateTimeout = window.setTimeout(() => this._update(), 2000);
    }

    connectedCallback() {
        super.connectedCallback();
        if (this.hasUpdated) this._update();
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        window.clearTimeout(this._updateTimeout);
    }

    render() {
        return html`
            ${this._error
                ? html` <span class="error">${this._error}</span> `
                : html` <span> ${this.token.substring(0, 3)}&nbsp;${this.token.substring(3, 6)} </span> `}
            ${svg`
                <svg class="countdown" viewBox="0 0 10 10" ?hidden=${!this.token}>
                    <circle cx="5" cy="5" r="4" class="bg" />
                    <circle
                        cx="5"
                        cy="5"
                        r="4"
                        style=${styleMap({ strokeDashoffset: Math.floor(this._age * -25).toString() })}
                    />
                </svg>
            `}
        `;
    }
}
