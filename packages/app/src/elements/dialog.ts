import { shared, mixins } from "../styles";
import { animateElement } from "../lib/animation";
import { Input } from "./input";
import { css, html, LitElement } from "lit";
import { property, query, customElement } from "lit/decorators.js";
import "./spinner";

@customElement("pl-dialog")
export class Dialog<I, R> extends LitElement {
    static openDialogs = new Set<Dialog<any, any>>();

    static closeAll() {
        for (const dialog of Dialog.openDialogs) {
            if (!dialog.preventAutoClose) {
                dialog.done();
            }
        }
    }

    @property({ type: Boolean })
    open: boolean = false;

    @property({ type: Boolean })
    preventDismiss: boolean = false;

    @property({ type: Boolean })
    preventAutoClose: boolean = false;

    @property({ type: Boolean })
    dismissOnTapOutside: boolean = true;

    @property({ type: Boolean })
    loading: boolean = false;

    @query(".inner")
    protected _inner: HTMLDivElement;

    readonly hideApp: boolean = false;

    isShowing: boolean = false;
    private _hideTimeout?: number;
    private _resolve: ((result?: R) => void) | null;

    protected done(result?: R) {
        this._resolve && this._resolve(result);
        this._resolve = null;
        this.open = false;
        Dialog.openDialogs.delete(this);
    }

    async show(_input: I = undefined as any as I) {
        Dialog.openDialogs.add(this);
        this.open = true;

        return new Promise<R>((resolve) => {
            this._resolve = resolve as (r?: R) => void;
        });
    }

    static styles = [
        shared,
        css`
            :host {
                display: block;
                ${mixins.fullbleed()};
                z-index: 10;
                --spacing: 0.6em;
            }

            :host(:not([open])) {
                pointer-events: none;
            }

            .dialog-header {
                padding: calc(2 * var(--spacing)) calc(2 * var(--spacing)) var(--spacing);
                flex-shrink: 0;
                text-align: start;
            }

            .dialog-header .title-icon {
                /* Account for the shared SVG scale. */
                width: 1.12em;
                height: 1.12em;
                font-size: calc(0.9lh / 1.12);
            }

            .outer {
                padding: 0.5em;
                box-sizing: border-box;
                transition: transform 400ms cubic-bezier(0.6, 0, 0.2, 1), opacity 400ms cubic-bezier(0.6, 0, 0.2, 1);
            }

            .scrim {
                background: var(--dialog-backdrop, transparent);
                -webkit-backdrop-filter: blur(8px);
                backdrop-filter: blur(8px);
                opacity: 0;
                transition: opacity 400ms cubic-bezier(0.6, 0, 0.2, 1);
                ${mixins.fullbleed()};
                position: fixed;
            }

            :host([open]) .scrim {
                opacity: 1;
            }

            ${mixins.overlay(".inner")}

            .inner {
                position: relative;
                width: var(--pl-dialog-width, 100%);
                height: auto;
                max-height: 100%;
                box-sizing: border-box;
                max-width: var(--pl-dialog-max-width, 400px);
                z-index: 1;
                border-radius: var(--border-radius-large);
                display: flex;
                flex-direction: column;
            }

            .dialog-body {
                padding-top: calc(0.75 * var(--spacing));
                display: flex;
                flex-direction: column;
                min-height: 0;
                overflow: auto;
            }

            .dialog-fields {
                gap: var(--spacing);
            }

            .dialog-actions {
                flex-shrink: 0;
                padding: var(--spacing);
                max-height: 50vh;
                overflow-y: auto;
            }

            .dialog-header + .dialog-body {
                padding-top: 0;
            }

            :host(:not([open])) .outer {
                opacity: 0;
                /* Mirror the app frame's retreat as the dialog settles into its place. */
                transform: perspective(1000px) translateZ(150px) rotateX(-5deg);
            }

            .loading-scrim {
                background: rgba(255, 255, 255, 0.5);
                z-index: 10;
            }

            @supports (-webkit-overflow-scrolling: touch) {
                .outer {
                    padding-top: calc(var(--inset-top) + 0.5em);
                    padding-bottom: calc(var(--inset-bottom) + 0.5em);
                }
            }
        `,
    ];

    render() {
        return html`
            <div class="scrim"></div>

            <div class="fullbleed centering vertical layout outer" @click=${this._tappedOutside}>
                ${this.renderBefore()}
                <div id="inner" class="inner" @click=${(e: Event) => e.stopPropagation()}>${this.renderContent()}</div>
                ${this.renderAfter()}
            </div>

            <div class="fullbleed centering vertical layout loading-scrim" ?hidden=${!this.loading}>
                <pl-spinner ?active=${this.loading}></pl-spinner>
            </div>
        `;
    }

    protected renderHeader(title: string, icon: string, centered = false) {
        return html`
            <header class="dialog-header">
                <div
                    class="large semibold horizontal layout center-aligning half-spacing ${centered
                        ? "center-justifying text-centering"
                        : ""}"
                >
                    <pl-icon class="title-icon" .icon=${icon}></pl-icon>
                    <span>${title}</span>
                </div>
            </header>
        `;
    }

    protected renderBefore() {
        return html` <slot name="before"></slot> `;
    }

    protected renderContent() {
        return html` <slot></slot> `;
    }

    protected renderAfter() {
        return html` <slot name="after"></slot> `;
    }

    _back(e: Event) {
        if (this.open) {
            this.dismiss();
            e.preventDefault();
            e.stopPropagation();
        }
    }

    connectedCallback() {
        super.connectedCallback();
        window.addEventListener("backbutton", (e: Event) => this._back(e));
    }

    rumble() {
        animateElement(this._inner, { animation: "rumble", duration: 200, clear: true });
    }

    updated(changes: Map<string, any>) {
        if (changes.has("open")) {
            this._openChanged();
        }
    }

    _openChanged() {
        clearTimeout(this._hideTimeout);

        // Set _display: block_ if we're showing. If we're hiding
        // we need to wait until the transitions have finished before we
        // set _display: none_.
        if (this.open) {
            if (Input.activeInput) {
                Input.activeInput.blur();
            }
            this.style.display = "";
            this.offsetLeft;
            this.isShowing = true;
            this.setAttribute("open", "");
        } else {
            this.removeAttribute("open");
            this._hideTimeout = window.setTimeout(() => {
                this.style.display = "none";
                this.isShowing = false;
            }, 400);
        }

        this.dispatchEvent(
            new CustomEvent(this.open ? "dialog-open" : "dialog-close", {
                detail: { dialog: this },
                composed: true,
                bubbles: true,
            })
        );
    }

    private _tappedOutside() {
        if (this.dismissOnTapOutside) {
            this.dismiss();
        }
    }

    dismiss() {
        if (!this.preventDismiss) {
            this.dispatchEvent(new CustomEvent("dialog-dismiss", { bubbles: true, composed: true }));
            this.done();
        }
    }
}
