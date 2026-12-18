import { css, html, LitElement } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import { shared } from "../styles";

@customElement("pl-slider")
export class Slider extends LitElement {
    @property({ type: Number }) min: number = 1;
    @property({ type: Number }) max: number = 10;
    @property({ type: Number }) value: number = this.min;
    @property() unit: string = "";
    @property({ type: Number }) step: number = 1;
    @property() label: string = "";
    @property({ type: Boolean }) hideValue: boolean = false;

    @query("input") private _input: HTMLInputElement;

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                align-items: center;
                box-sizing: border-box;
                padding: var(--button-padding, 0.7em) 1.1em;
                background: var(--button-background);
                color: var(--button-color);
                border: var(--button-border-width) var(--button-border-style) var(--button-border-color);
                border-radius: var(--button-border-radius, 2em);
                font-size: inherit;
                --track-color: var(--slider-track-color, var(--border-color));
                --knob-color: var(--slider-knob-color, var(--button-primary-background));
                --track-size: var(--slider-track-size, 0.2em);
                --knob-size: var(--slider-knob-size, 1.5em);
            }

            input[type="range"] {
                -webkit-appearance: none;
                appearance: none;
                background: transparent;
                min-width: 0;
                margin: 0;
                padding: 0;
                flex: 1;
                height: auto;
                height: 1.3em;
            }

            input[type="range"]:focus {
                outline: none;
            }

            :host(:focus-within) {
                border-color: var(--button-focus-outline-color);
            }

            label {
                margin-right: 0.5em;
            }

            label:empty {
                display: none;
            }

            .value-display {
                margin-left: 0.5em;
                font-weight: var(--font-weight-semibold);
                font-variant-numeric: tabular-nums;
            }

            input[type="range"]::-webkit-slider-runnable-track {
                width: 100%;
                cursor: pointer;
                border-radius: var(--track-size);
                height: var(--track-size);
                background: var(--track-color);
            }

            input[type="range"]::-webkit-slider-thumb {
                -webkit-appearance: none;
                -moz-appearance: none;
                appearance: none;
                height: var(--knob-size);
                width: var(--knob-size);
                margin-top: calc(0.5 * var(--track-size) - 0.5 * var(--knob-size));
                position: relative;
                border-radius: 100%;
                background: linear-gradient(var(--knob-color), var(--knob-color)) var(--color-background);
                cursor: pointer;
                border: var(--button-primary-border-width) solid var(--button-primary-border-color);
                box-sizing: border-box;
            }

            input[type="range"]:active::-webkit-slider-thumb {
                transform: scale(1.1);
            }

            input[type="range"]::-moz-range-track {
                width: 100%;
                height: var(--track-size);
                cursor: pointer;
                background: var(--track-color);
                border-radius: var(--track-size);
            }

            input[type="range"]::-moz-range-thumb {
                -webkit-appearance: none;
                -moz-appearance: none;
                appearance: none;
                height: var(--knob-size);
                width: var(--knob-size);
                margin-top: calc(0.5 * var(--track-size) - 0.5 * var(--knob-size));
                position: relative;
                border-radius: 100%;
                background: linear-gradient(var(--knob-color), var(--knob-color)) var(--color-background);
                cursor: pointer;
                border: var(--button-primary-border-width) solid var(--button-primary-border-color);
                box-sizing: border-box;
            }

            input[type="range"]:active::-moz-range-thumb {
                transform: scale(1.1);
            }
        `,
    ];

    render() {
        return html`
            <label>${this.label}</label>

            <input
                type="range"
                .value=${this.value.toString()}
                .min=${this.min.toString()}
                .max=${this.max.toString()}
                .step=${this.step.toString()}
                @input=${() => this._inputChange()}
            />

            <span class="value-display" ?hidden=${this.hideValue}>${this.value}${this.unit}</span>
        `;
    }

    private _inputChange() {
        const prev = this.value;
        this.value = parseFloat(this._input.value);
        this.dispatchEvent(
            new CustomEvent("change", { detail: { prev: prev, value: this.value }, composed: true, bubbles: true })
        );
    }
}
