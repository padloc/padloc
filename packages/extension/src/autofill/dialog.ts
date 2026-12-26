import { translate as $l } from "@padloc/locale/src/translate";
import { LitElement, html, css, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { sidebarButton } from "../sidebar";
import { sidebarPort, FieldFocus, pickerPort, Choice, Suggestions, lifetime, Outcome, FocusCheck } from "./protocol";

// The toolbar picker also handles passkey approval and the site icon preference.
@customElement("pl-login-picker")
export class LoginDialog extends LitElement {
    @query("dialog") private dialog: HTMLDialogElement;
    @state() private details?: Suggestions;
    @state() private error = "";
    @state() private busy = false;
    @state() private muted = false;
    @state() private filter = "";
    @state() private collapsed = false;
    private field?: FieldFocus;
    private refresh?: () => void;
    private port?: Runtime.Port;
    private timer?: number;

    static styles = css`
        :host([slot="suggestions"]) {
            display: flex;
            flex-direction: column;
            position: relative;
            z-index: 1;
            max-height: 43vh;
            flex: 0 1 auto;
            min-height: 0;
            color: var(--color-foreground);
            background: var(--color-background);
            border-bottom: 1px solid var(--button-border-color);
        }
        .summary {
            padding: 10px 14px;
            display: flex;
            align-items: center;
            gap: 8px;
            text-align: start;
        }
        .summary bdi {
            overflow-wrap: anywhere;
            flex: 1;
            min-width: 0;
        }
        .summary small {
            color: var(--color-primary);
        }
        .summary svg {
            flex: none;
        }
        .summary[aria-expanded="true"] svg {
            transform: rotate(180deg);
        }
        .fields button.preferred {
            background: var(--button-primary-background);
            color: var(--button-primary-color);
        }
        :host([slot="suggestions"]) .row {
            padding: 9px;
        }
        :host([slot="suggestions"]) .action {
            font-size: 0.82em;
        }
        :host([slot="suggestions"]) .fields {
            margin-bottom: 12px;
        }
        :host([slot="suggestions"]) .choices {
            overscroll-behavior: contain;
        }
        :host([slot="suggestions"]) input {
            margin: 0 0 8px;
        }
        dialog {
            padding: 0;
            border: 1px solid var(--button-border-color, transparent);
            border-radius: var(--border-radius-large, 18px);
            width: calc(100% - 24px);
            max-height: calc(100% - 24px);
            box-sizing: border-box;
            color: var(--color-foreground);
            background: var(--color-background);
            box-shadow: 0 12px 40px rgb(0 0 0 / 18%);
        }
        dialog[open] {
            display: flex;
            flex-direction: column;
        }
        dialog::backdrop {
            background: var(--dialog-backdrop, rgb(0 0 0 / 18%));
            backdrop-filter: blur(8px);
        }
        header {
            padding: 18px 18px 10px;
            overflow-wrap: anywhere;
        }
        h2:focus {
            outline: none;
        }
        h2 {
            margin: 4px 0;
            font: inherit;
            font-weight: 700;
            font-size: 1.15em;
            direction: ltr;
            text-align: start;
        }
        small {
            display: block;
            opacity: 0.8;
            font-size: 0.86em;
        }
        .choices {
            overflow: auto;
            padding: 4px 10px;
        }
        button,
        input {
            color: inherit;
            font: inherit;
            background: transparent;
            border: none;
            border-radius: var(--border-radius, 10px);
            padding: 12px;
            box-sizing: border-box;
        }
        button {
            cursor: pointer;
            width: 100%;
            font-weight: 600;
        }
        button:hover,
        button:focus-visible,
        input,
        .row {
            background: var(--button-background);
        }
        button:focus-visible,
        input:focus-visible {
            outline: 2px solid var(--color-primary);
            outline-offset: -2px;
        }
        .row {
            display: flex;
            gap: 8px;
            align-items: center;
            text-align: start;
            margin-bottom: 6px;
            overflow-wrap: anywhere;
        }
        .fields {
            display: flex;
            flex-wrap: wrap;
            gap: 4px;
            margin: -2px 0 8px;
        }
        .fields button {
            flex: 1;
            font-size: 0.86em;
            padding: 7px;
            background: var(--button-background);
            overflow-wrap: anywhere;
        }
        .fields button:hover {
            box-shadow: inset 0 0 0 1px var(--color-primary);
        }
        .row:hover {
            box-shadow: inset 0 0 0 1px var(--color-primary);
        }
        .account {
            flex: 1;
            min-width: 0;
        }
        .account small {
            font-weight: 400;
            margin-top: 3px;
        }
        .action {
            background: var(--button-primary-background);
            color: var(--button-primary-color);
            border-radius: 8px;
            font-size: 0.85em;
            padding: 7px 9px;
            max-width: 40%;
        }
        .hint {
            margin: 4px 12px 12px;
            line-height: 1.4;
        }
        footer {
            padding: 0 10px 8px;
        }
        p {
            margin: 10px 8px;
        }
        input {
            width: 100%;
            margin-top: 8px;
        }
    `;

    connectSidebar(unlockId: string, tab: Tabs.Tab, field: FieldFocus, refresh: () => void) {
        this.field = field;
        this.refresh = refresh;
        window.addEventListener("blur", this.lostFocus);
        const port = (this.port = browser.runtime.connect({ name: sidebarPort }));
        port.onMessage.addListener((message) => {
            const data = message as Suggestions | { result: Outcome };
            if (!this.isConnected) return;
            if ("result" in data) {
                if (data.result === "filled") this.remove();
                else this.expire(data.result);
                return;
            }
            if (!tab.url || data.origin !== new URL(tab.url).origin || data.action !== field.action)
                return this.remove();
            this.details = data;
        });
        port.onDisconnect.addListener(() => {
            if (!this.isConnected) return;
            this.remove();
            // The browser can suspend an idle worker while the sidebar stays open.
            if (this.details && !this.busy) refresh();
        });
        port.postMessage({ unlockId, tabId: tab.id, windowId: tab.windowId, url: tab.url, field });
    }

    connect(unlockId: string, tab: Tabs.Tab) {
        const port = (this.port = browser.runtime.connect({ name: pickerPort }));
        window.addEventListener("blur", this.lostFocus);
        port.onDisconnect.addListener(() => {
            if (!this.isConnected) return;
            if (this.details) this.expire();
            else this.remove();
        });
        port.onMessage.addListener(async (message) => {
            const data = message as Suggestions | FocusCheck | { result: Outcome };
            if (!this.isConnected) return;
            if ("focusToken" in data) {
                // Only this toolbar view can attest to focus. Check it after the
                // asynchronous tab lookup, including after a shared-vault refresh.
                const [current] = await browser.tabs.query({ active: true, currentWindow: true });
                if (!this.isConnected) return;
                const focused =
                    this.busy &&
                    this.dialog.open &&
                    current?.id === tab.id &&
                    current?.windowId === tab.windowId &&
                    current?.url === tab.url &&
                    browser.extension.getViews({ type: "popup" }).includes(window) &&
                    document.visibilityState === "visible" &&
                    document.hasFocus();
                port.postMessage({ focusToken: data.focusToken, focused });
                return;
            }
            if ("result" in data) {
                if (data.result === "filled") window.close();
                else this.expire(data.result);
                return;
            }
            if (data.inline) {
                const key = "mute:" + data.origin;
                this.muted = !!(await browser.storage.session.get(key))[key];
            }
            this.details = data;
            await this.updateComplete;
            if (!this.isConnected) return;
            this.dialog.showModal();
            if (data.choices.length) this.timer = window.setTimeout(() => this.expire(), lifetime);
        });
        port.postMessage({ unlockId, tabId: tab.id, url: tab.url });
    }

    private lostFocus = () => {
        if (this.busy) this.remove();
    };

    disconnectedCallback() {
        window.removeEventListener("blur", this.lostFocus);
        clearTimeout(this.timer);
        this.port?.disconnect();
        super.disconnectedCallback();
    }

    private expire(outcome?: Outcome) {
        clearTimeout(this.timer);
        this.busy = false;
        this.error =
            outcome === "partial"
                ? $l("Only part of the form was filled. Check the page before continuing.")
                : $l("The page changed or the request expired. Reopen Padloc to try again.");
    }

    private async toggleMute() {
        const key = "mute:" + this.details!.origin;
        if (this.muted) await browser.storage.session.remove(key);
        else await browser.storage.session.set({ [key]: true });
        this.muted = !this.muted;
    }

    private choose(e: MouseEvent, choice: Pick<Choice, "id">) {
        if (
            !e.isTrusted ||
            !document.hasFocus() ||
            this.busy ||
            this.error ||
            document.visibilityState !== "visible" ||
            (!this.field && !this.dialog.open)
        )
            return;
        this.busy = true;
        this.port?.postMessage(choice.id);
    }

    private keydown(e: KeyboardEvent) {
        e.stopPropagation();
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        const buttons = Array.from(this.renderRoot.querySelectorAll<HTMLButtonElement>(".choices button"));
        if (!buttons.length) return;
        e.preventDefault();
        const current = buttons.indexOf(e.target as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? current + 1 : current < 0 ? buttons.length - 1 : current - 1;
        buttons[(next + buttons.length) % buttons.length].focus();
    }

    render() {
        const data = this.details;
        if (!data) return nothing;
        const choices = data.choices.filter((c) =>
            (c.name + " " + c.description).toLocaleLowerCase().includes(this.filter.toLocaleLowerCase())
        );
        const search =
            data.choices.length > 5 && !this.error
                ? html`<input
                      type="search"
                      aria-label=${$l("Search accounts")}
                      placeholder=${$l("Search accounts")}
                      @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                  />`
                : nothing;
        const rows = html`<div class="choices" aria-busy=${this.busy}>
            ${this.field ? search : nothing}
            ${this.error
                ? html`<p role="alert">${this.error}</p>
                      ${this.refresh ? html`<button @click=${this.refresh}>${$l("Retry")}</button>` : nothing}`
                : choices.length
                ? choices.map(
                      (choice) => html` <button
                              class="row"
                              ?disabled=${this.busy}
                              @click=${(e: MouseEvent) => this.choose(e, choice)}
                          >
                              <span class="account"
                                  ><bdi>${choice.name}</bdi><small><bdi>${choice.description}</bdi></small></span
                              >
                              <span class="action"
                                  >${choice.action === "passkey"
                                      ? $l("Use passkey")
                                      : choice.action === "totp"
                                      ? $l("Fill code")
                                      : data.action === "email"
                                      ? $l("Fill email")
                                      : choice.action === "username"
                                      ? $l("Fill username")
                                      : choice.action === "password"
                                      ? $l("Fill password")
                                      : $l("Fill login")}</span
                              >
                          </button>
                          ${choice.fields?.length
                              ? html`<div class="fields">
                                    ${choice.fields.map(
                                        (field) => html`<button
                                            class=${field.action === this.field?.focused ? "preferred" : ""}
                                            ?disabled=${this.busy}
                                            aria-label=${[
                                                field.action === "password" ? $l("Fill password") : $l("Fill username"),
                                                field.label,
                                                choice.name,
                                            ].join(" · ")}
                                            @click=${(e: MouseEvent) => this.choose(e, field)}
                                            title=${field.action === "password"
                                                ? $l("Fill password")
                                                : $l("Fill username")}
                                        >
                                            ${field.label}
                                        </button>`
                                    )}
                                </div>`
                              : nothing}`
                  )
                : html`<p role="status">${$l("No matching accounts")}</p>`}
            ${!this.field && !this.error && data.action === "login" && choices.some((c) => c.action === "password")
                ? html`<small class="hint"
                      >${$l("To fill both fields, add a Username or Email Address field to the saved login.")}</small
                  >`
                : nothing}
        </div>`;
        if (this.field) {
            const focused =
                data.action === "email"
                    ? $l("Email Address")
                    : this.field.focused === "username"
                    ? $l("Username")
                    : this.field.focused === "password"
                    ? $l("Password")
                    : $l("One-Time Password");
            return html`<button
                    class="summary"
                    aria-expanded=${!this.collapsed}
                    @click=${() => (this.collapsed = !this.collapsed)}
                >
                    <bdi dir="ltr">${new URL(data.origin).host}</bdi><small>${focused}</small>
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                        <path
                            d="M3 6l5 5 5-5"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                        />
                    </svg>
                </button>
                ${this.collapsed
                    ? nothing
                    : html`<div style="display:contents" @keydown=${this.keydown}>${rows}</div>`}`;
        }
        return html`<dialog aria-labelledby="destination" @close=${() => this.remove()} @keydown=${this.keydown}>
            <header>
                <small>${$l("Sign in to")}</small>
                <h2 tabindex="-1" autofocus id="destination">${new URL(data.origin).host}</h2>
                ${search}
            </header>
            ${rows}
            <footer>
                ${sidebarButton()}
                ${data.inline
                    ? html`<button @click=${this.toggleMute}>
                          <small
                              >${this.muted
                                  ? $l("Show the icon on this site")
                                  : $l("Hide the icon here until browser restart")}</small
                          >
                      </button>`
                    : nothing}
                <button @click=${() => this.dialog.close()}>${$l("Browse vaults")}</button>
            </footer>
        </dialog>`;
    }
}
