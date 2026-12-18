import { css, html, LitElement } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";

@customElement("pl-drawer")
export class Drawer extends LitElement {
    @property({ type: Boolean, reflect: true })
    collapsed: boolean = false;

    @state()
    private _innerSize = 0;

    @query(".inner")
    private _inner: HTMLDivElement;

    // Font loading and narrower viewports can reflow slotted text without changing the DOM.
    private _resizeObserver = new ResizeObserver(([entry]) => {
        // Keep fractional pixels so overflow clipping does not cut into the last control.
        this._innerSize = entry.contentRect.height;
    });

    async connectedCallback() {
        super.connectedCallback();
        await this.updateComplete;
        if (this.isConnected) {
            this._resizeObserver.observe(this._inner);
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._resizeObserver.disconnect();
    }

    updated() {
        this.style.height = this.collapsed ? "0" : `${this._innerSize}px`;
    }

    updateInnerSize() {
        setTimeout(() => (this._innerSize = parseFloat(getComputedStyle(this._inner).height) || 0), 100);
    }

    static styles = [
        css`
            :host {
                display: block;
                overflow: hidden;
                transition: height 0.3s;
            }

            :host(.springy) {
                transition: height 0.4s cubic-bezier(0.08, 0.85, 0.3, 1.15) 0s;
            }

            :host([collapsed]) {
                height: 0;
            }
        `,
    ];

    render() {
        return html`
            <div class="inner">
                <slot></slot>
            </div>
        `;
    }
}
