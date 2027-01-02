import { Input } from "./input";
import "./icon";
import "./button";
import { customElement } from "lit/decorators.js";
import { css, html } from "lit";

@customElement("pl-password-input")
export class PasswordInput extends Input {
    constructor() {
        super();
        this.type = "password";
    }

    static styles = [
        ...Input.styles,
        css`
            input {
                font-family: var(--font-family-mono);
            }

            ::placeholder {
                font-family: var(--font-family);
            }
        `,
    ];

    _keydown(event: KeyboardEvent) {
        // Buttons inside the input handle their own Enter key.
        if (event.key === "Enter" && event.composedPath()[0] !== this._inputElement) return;
        super._keydown(event);
    }

    _renderAfter() {
        return html`
            <pl-button class="slim right-half-margined transparent round" @click=${this._toggleMasked}>
                <pl-icon icon="${this.type === "password" ? "show" : "hide"}"> </pl-icon>
            </pl-button>
            ${super._renderAfter()}
        `;
    }

    private _toggleMasked() {
        this.type = this.type === "password" ? "text" : "password";
    }
}
