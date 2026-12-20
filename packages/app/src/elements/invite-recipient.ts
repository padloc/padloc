import { until } from "lit/directives/until.js";
import { translate as $l } from "@padloc/locale/src/translate";
import { Invite } from "@padloc/core/src/invite";
import { formatDateFromNow } from "../lib/util";
import { shared } from "../styles";
import { app } from "../globals";
import { alert, confirm } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { Button } from "./button";
import { Input } from "./input";
import "./icon";
import "./scroller";
import "./spinner";
import { customElement, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";

@customElement("pl-invite-recipient")
export class InviteRecipient extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^invite\/([^\/]+)\/([^\/]+)/;

    @state()
    private _invite: Invite | null = null;

    @state()
    private _loading = false;

    @query("#submitButton")
    private _submitButton: Button;

    @query("#codeInput")
    private _codeInput: Input;

    async handleRoute([orgId, inviteId]: [string, string]) {
        if (!app.account) {
            return;
        }
        this._loading = true;
        try {
            this._invite = await app.getInvite(orgId, inviteId);
            if (this._invite && this._invite.email !== app.account.email) {
                this.redirect(`orgs/${orgId}/invites/${inviteId}`);
            }
        } catch (e) {
            this._invite = null;
        }
        this._loading = false;
    }

    private async _submit() {
        if (this._submitButton.state === "loading") {
            return;
        }

        if (!this._codeInput.value) {
            alert($l("Please enter a confirmation code!"), {
                type: "warning",
                title: $l("Confirmation Code Required"),
            });
            return;
        }

        this._submitButton.start();
        try {
            const success = await app.acceptInvite(this._invite!, this._codeInput.value.toLowerCase());
            if (success) {
                this._submitButton.success();
                await alert(
                    $l(
                        "You have successfully accepted the invite. You'll be notified once you've been granted access."
                    ),
                    { type: "success", title: $l("Invite Accepted") }
                );
                this.go("");
            } else {
                this._submitButton.fail();
                alert($l("Wrong confirmation code. Please try again!"), {
                    type: "warning",
                    title: $l("Invalid Confirmation Code"),
                });
                return;
            }
        } catch (e) {
            this._submitButton.fail();
            alert(e.message || $l("Something went wrong. Please try again later!"), {
                title: $l("Couldn’t Accept Invite"),
                type: "warning",
            });
        }
    }

    private async _dismiss() {
        if (
            await confirm($l("Are you sure you want to dismiss this invite?"), $l("Dismiss"), $l("Cancel"), {
                title: $l("Dismiss Invite"),
            })
        ) {
            this.go("");
        }
    }

    static styles = [
        shared,
        css`
            :host {
                position: relative;
                background: var(--color-background);
            }
        `,
    ];

    render() {
        if (this._loading) {
            return html`<div class="fullbleed centering layout">
                <pl-spinner active></pl-spinner>
            </div>`;
        }

        if (!this._invite) {
            return html` <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go("")}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="stretch large padded">${$l("Invite")}</div>
                </header>
                <div class="centering layout stretch">${$l("Invite not found.")}</div>
            </div>`;
        }

        const { expires, expired, accepted, purpose } = this._invite!;

        const status = expired
            ? { icon: "time", class: "warning", text: $l("This invite has expired") }
            : accepted
            ? { icon: "check", class: "", text: $l("Accepted") }
            : {
                  icon: "time",
                  class: "",
                  text: until(
                      (async () => {
                          return $l("expires {0}", await formatDateFromNow(expires));
                      })()
                  ),
              };

        const invitor = this._invite.invitedBy
            ? this._invite.invitedBy.name
                ? `${this._invite.invitedBy.name} <${this._invite.invitedBy.email}>`
                : this._invite.invitedBy.email
            : "Someone";

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go("")}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="stretch large padded">${$l("Invite")}</div>

                    <div class="small tag ${status.class}">
                        <pl-icon icon="${status.icon}" class="inline"></pl-icon>
                        ${status.text}
                    </div>
                </header>

                <pl-scroller class="stretch">
                    <div class="center-aligning vertical layout fill-vertically">
                        <div class="max-width-30em padded double-margined box">
                            <div class="large spacer"></div>

                            <div class="margined text-centering">
                                ${purpose === "confirm_membership"
                                    ? $l("{0} requested to confirm your membership with", invitor)
                                    : $l("{0} invited to join", invitor)}
                            </div>

                            <div class="huge padded margined highlighted text-centering">
                                <pl-icon icon="members" class="inline"></pl-icon>
                                <span>${this._invite.org.name}</span>
                            </div>

                            ${accepted || expired
                                ? html`
                                      <div class="double-margined padded negative highlighted text-centering box">
                                          ${accepted
                                              ? $l("You have already accepted this invite!")
                                              : $l("This invite has expired!")}
                                      </div>

                                      <pl-button class="margined transparent" @click=${() => this.go("")}>
                                          ${$l("Dismiss")}
                                      </pl-button>
                                  `
                                : html`
                                      <div class="double-margined text-centering">
                                          ${$l(
                                              "Please enter the confirmation code provided to you by the organization owner!"
                                          )}
                                      </div>

                                      <pl-input
                                          id="codeInput"
                                          class="large double-margined mono"
                                          .label=${$l("Confirmation Code")}
                                          .placeholder=${$l("Enter confirmation code")}
                                      >
                                      </pl-input>

                                      <div class="horziontal margined evenly stretching spacing horizontal layout">
                                          <pl-button id="submitButton" class="primary" @click=${this._submit}>
                                              ${$l("Submit")}
                                          </pl-button>
                                          <pl-button @click=${this._dismiss} class="transparent">
                                              ${$l("Dismiss")}
                                          </pl-button>
                                      </div>
                                  `}
                        </div>
                    </div>
                </pl-scroller>
            </div>
        `;
    }
}
