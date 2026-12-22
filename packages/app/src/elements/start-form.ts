import { mixins, shared } from "../styles";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { animateElement, animateCascade } from "../lib/animation";
import "./logo";
import "./icon";
import { css, html, LitElement } from "lit";
import { state } from "lit/decorators.js";
import { base64ToString } from "@padloc/core/src/encoding";

export abstract class StartForm extends Routing(StateMixin(LitElement)) {
    static styles = [
        shared,
        css`
            @keyframes reveal {
                from {
                    transform: translate(0, 30px);
                    opacity: 0;
                }
            }

            @keyframes fade {
                to {
                    transform: translate(0, -200px);
                    opacity: 0;
                }
            }

            :host {
                transition: opacity 1s;
            }

            :host(:not([active])) {
                pointer-events: none;
                opacity: 0;
            }

            :host,
            .wrapper {
                display: flex;
                flex-direction: column;
                align-items: center;
                ${mixins.fullbleed()};
                ${mixins.scroll()};
            }

            form {
                width: 100%;
                box-sizing: border-box;
                max-width: 27em;
                --button-font-weight: var(--font-weight-semibold);
                --button-ghost-font-weight: var(--font-weight-semibold);
                position: relative;
                isolation: isolate;
                border: 1px solid transparent;
                border-radius: var(--border-radius-large);
            }

            [slot="label-icon"] {
                ${mixins.fontWeightWithIcon(css`var(--font-weight-semibold)`)}
            }

            /* Keep the blur off the form so fixed popovers stay viewport-relative. */
            form::after {
                content: "";
                position: absolute;
                inset: -1px;
                z-index: -1;
                pointer-events: none;
                border-radius: inherit;
                -webkit-backdrop-filter: blur(16px) saturate(105%);
                backdrop-filter: blur(16px) saturate(105%);
                box-shadow: var(--start-form-shadow);
                background: var(--start-form-background, var(--color-background));
            }

            form::before {
                content: "";
                position: absolute;
                inset: -1px;
                border-radius: inherit;
                border: 1px solid transparent;
                background: var(--start-form-border) border-box;
                -webkit-mask: linear-gradient(white 0 0) padding-box, linear-gradient(white 0 0);
                -webkit-mask-composite: xor;
                mask: linear-gradient(white 0 0) padding-box, linear-gradient(white 0 0);
                mask-composite: exclude;
                pointer-events: none;
            }

            pl-logo {
                margin: 1.5em 1em;
                color: var(--color-foreground);
                height: var(--start-logo-height, 5em);
                width: var(--start-logo-width, auto);
            }

            :host(:not([active])) pl-logo {
                display: none;
            }

            .hint {
                font-size: var(--font-size-small);
                box-sizing: border-box;
                padding: var(--spacing);
                transition: color 0.2s;
            }
        `,
    ];

    protected _labelIcon(icon: string) {
        return html`<pl-icon
            slot="label-icon"
            icon=${icon}
            class="inline right-margined"
            aria-hidden="true"
        ></pl-icon>`;
    }

    protected get _authToken() {
        return this.router.params.authToken || "";
    }

    protected get _deviceTrusted() {
        return this.router.params.deviceTrusted === "true";
    }

    protected get _email() {
        return this.router.params.email || "";
    }

    protected get _name() {
        return this.router.params.name || "";
    }

    @state()
    protected get _invite(): {
        id: string;
        invitor: string;
        orgId: string;
        orgName: string;
        email: string;
    } | null {
        try {
            return JSON.parse(base64ToString(this.router.params.invite));
        } catch (e) {
            return null;
        }
    }

    protected _animateIn(nodes: Iterable<Node | Element>) {
        return animateCascade(nodes, {
            animation: "reveal",
            duration: 1000,
            fullDuration: 1500,
            initialDelay: 300,
            fill: "backwards",
            clear: 3000,
        });
    }

    protected _animateOut(nodes: Iterable<Node | Element>) {
        animateCascade(nodes, {
            animation: "fade",
            duration: 400,
            fullDuration: 600,
            initialDelay: 0,
            fill: "forwards",
            easing: "cubic-bezier(1, 0, 0.2, 1)",
            clear: 3000,
        });
    }

    updated(changes: Map<string, any>) {
        if (changes.has("active")) {
            this.active ? this.reset() : this.done();
        }
    }

    reset() {
        this._animateIn(this.renderRoot.querySelectorAll(".animated:not([collapsed])"));
        this.requestUpdate();
    }

    done() {
        this._animateOut(this.renderRoot.querySelectorAll(".animated:not([collapsed])"));
    }

    rumble() {
        animateElement(this.renderRoot.querySelector("form")!, { animation: "rumble", duration: 200, clear: true });
    }
}
