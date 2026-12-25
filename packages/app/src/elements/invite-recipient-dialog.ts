import { until } from "lit/directives/until.js";
import { translate as $l } from "@padloc/locale/src/translate";
import { Invite } from "@padloc/core/src/invite";
import { formatDateFromNow } from "../lib/util";
import { app } from "../globals";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { Input } from "./input";
import "./icon";
import "./spinner";
import { customElement, query, state } from "lit/decorators.js";
import { css, html } from "lit";

@customElement("pl-invite-recipient-dialog")
export class InviteRecipientDialog extends Dialog<Promise<Invite | null>, "owner" | void> {
    private _request?: Promise<Invite | null>;

    @state()
    private _invite?: Invite | null;

    @state()
    private _error?: { title: string; message: string };

    @state()
    private _success = false;

    @query("#submitButton")
    private _submitButton: Button;

    @query("#codeInput")
    private _codeInput: Input;

    show(request: Promise<Invite | null>) {
        this._request = request;
        this._invite = undefined;
        this._error = undefined;
        this._success = false;
        request.then((invite) => {
            if (request !== this._request || !this.open || app.state.locked) return;
            if (invite && invite.email !== app.account?.email) {
                this.done("owner");
                return;
            }
            this._invite = invite;
        });
        return super.show();
    }

    protected done(result?: "owner") {
        this._request = undefined;
        this._invite = undefined;
        super.done(result);
    }

    private async _submit() {
        const invite = this._invite;
        if (!invite || this._submitButton.state === "loading") return;

        if (!this._codeInput.value) {
            this._error = { title: $l("Confirmation Code Required"), message: $l("Please enter a confirmation code!") };
            this._codeInput.focus();
            return;
        }

        this._error = undefined;
        this._submitButton.start();
        try {
            // Acceptance mutates the invite before the server confirms the request.
            const success = await app.acceptInvite(invite.clone(), this._codeInput.value.toLowerCase());
            if (invite !== this._invite) return;
            if (success) {
                this._success = true;
                return;
            }
            this._error = {
                title: $l("Invalid Confirmation Code"),
                message: $l("Wrong confirmation code. Please try again!"),
            };
        } catch (e) {
            if (invite !== this._invite) return;
            this._error = {
                title: $l("Couldn’t Accept Invite"),
                message: e.message || $l("Something went wrong. Please try again later!"),
            };
        }
        this._submitButton.fail();
        this._codeInput.focus();
    }

    static styles = [
        ...Dialog.styles,
        css`
            :host {
                --pl-dialog-max-width: 27em;
            }

            .dialog-fields {
                padding: calc(2 * var(--spacing));
                gap: calc(2 * var(--spacing));
                overflow-wrap: anywhere;
            }

            .dialog-actions {
                padding: var(--spacing) calc(2 * var(--spacing)) calc(2 * var(--spacing));
            }

            #codeInput {
                --input-font-family: var(--font-family-mono);
            }
        `,
    ];

    renderContent() {
        const invite = this._invite;
        if (invite === undefined) {
            return html`<div class="double-padded centering layout"><pl-spinner active></pl-spinner></div>`;
        }

        if (!invite || this._success) {
            return html`
                ${this._success
                    ? this.renderHeader($l("Invite Accepted"), "check")
                    : this.renderHeader($l("Invite"), "mail")}
                <div class="dialog-body">
                    <div class="double-padded">
                        ${this._success
                            ? $l(
                                  "You have successfully accepted the invite. You'll be notified once you've been granted access."
                              )
                            : $l("Invite not found.")}
                    </div>
                </div>
                <footer class="dialog-actions">
                    <pl-button class="primary" @click=${this.dismiss}
                        >${this._success ? $l("OK") : $l("Dismiss")}</pl-button
                    >
                </footer>
            `;
        }

        const { expires, expired, accepted, purpose, invitedBy } = invite;
        const name = invitedBy?.name?.trim();
        const [before, after] = (
            purpose === "confirm_membership"
                ? $l("{0} requested to confirm your membership with")
                : $l("{0} invited you to join")
        ).split("{0}");

        return html`
            <header class="dialog-header horizontal center-aligning spacing layout">
                <div class="large semibold stretch horizontal layout center-aligning half-spacing">
                    <pl-icon class="title-icon" icon="mail"></pl-icon>
                    <span>${$l("Invite")}</span>
                </div>
                <div class="small tag ${expired ? "warning" : ""}">
                    <pl-icon icon=${accepted && !expired ? "check" : "time"} class="inline"></pl-icon>
                    ${expired
                        ? $l("This invite has expired")
                        : accepted
                        ? $l("Accepted")
                        : until(
                              formatDateFromNow(expires).then((date) => $l("expires {0}", date)),
                              ""
                          )}
                </div>
            </header>
            <div class="dialog-body">
                <div class="dialog-fields vertical layout">
                    <div class="horizontally-padded text-centering">
                        ${before}
                        <strong>
                            ${invitedBy?.email ? name : name || "Someone"}
                            ${invitedBy?.email
                                ? html`<span class="semibold ${name ? "subtle" : ""}"
                                      >${name ? `<${invitedBy.email}>` : invitedBy.email}</span
                                  >`
                                : null}
                        </strong>
                        ${after}
                    </div>
                    <div class="huge text-centering">
                        <pl-icon icon="org" class="inline"></pl-icon>
                        <span>${invite.org.name}</span>
                    </div>
                    ${accepted || expired
                        ? html`<div class="padded negative highlighted text-centering box">
                              ${accepted
                                  ? $l("You have already accepted this invite!")
                                  : $l("This invite has expired!")}
                          </div>`
                        : html`
                              <div class="horizontally-padded text-centering">
                                  ${$l("Please enter the confirmation code provided to you by the Space owner!")}
                              </div>
                              <pl-input
                                  id="codeInput"
                                  .label=${$l("Confirmation Code")}
                                  .placeholder=${$l("Enter confirmation code")}
                                  @enter=${this._submit}
                                  @escape=${this.dismiss}
                              ></pl-input>
                              ${this._error
                                  ? html`<div role="alert" class="negative highlighted padded text-centering">
                                        <strong class="block">${this._error.title}</strong>${this._error.message}
                                    </div>`
                                  : null}
                          `}
                </div>
            </div>
            <footer class="dialog-actions evenly stretching spacing horizontal layout">
                ${accepted || expired
                    ? html`<pl-button class="transparent" @click=${this.dismiss}>${$l("Dismiss")}</pl-button>`
                    : html`
                          <pl-button id="submitButton" class="primary" @click=${this._submit}
                              >${$l("Accept Invite")}</pl-button
                          >
                          <pl-button class="transparent" @click=${this.dismiss}>${$l("Not Now")}</pl-button>
                      `}
            </footer>
        `;
    }
}
