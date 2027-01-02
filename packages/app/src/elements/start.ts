import "./watercolor";
import { shared, mixins } from "../styles";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import type { StartupUnlock } from "../lib/startup-unlock";
import "./unlock";
import "./recover";
import "./login-signup";
import { property, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";
import { keyed } from "lit-html/directives/keyed.js";

export class Start extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^(start|unlock|login|signup|recover)/;

    @property({ type: Boolean })
    asAdmin = false;

    @property({ attribute: false })
    startupUnlock?: StartupUnlock;

    @property({ attribute: false })
    quickBlooms = false;

    @state()
    private _page: string;

    private _bloomKey = 0;

    protected willUpdate(changes: Map<string, unknown>) {
        // Replay on entry, but let the blooms finish while the start view slides away.
        if (changes.has("active") && this.active) this._bloomKey++;
    }

    handleRoute([page]: [string]) {
        this.quickBlooms = false;
        this._page = page;
    }

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                flex-direction: column;
                z-index: 5;
                isolation: isolate;
                transition: transform 0.4s cubic-bezier(1, 0, 0.2, 1);
                ${mixins.fullbleed()};
            }

            :host(:not([active])) {
                pointer-events: none;
                transition-delay: 0.4s;
                transform: translate3d(0, -100%, 0);
            }
        `,
    ];

    render() {
        return html`
            ${keyed(
                this._bloomKey,
                html`<pl-watercolor start animate ?quick=${this.quickBlooms} aria-hidden="true"></pl-watercolor>`
            )}
            <pl-login-signup
                class="fullbleed"
                ?invisible=${!["start", "login", "signup"].includes(this._page)}
                .asAdmin=${this.asAdmin}
            ></pl-login-signup>

            <pl-unlock
                class="fullbleed"
                .startupUnlock=${this.startupUnlock}
                ?invisible=${this._page !== "unlock"}
            ></pl-unlock>

            <pl-recover class="fullbleed" ?invisible=${this._page !== "recover"}></pl-recover>
        `;
    }
}
