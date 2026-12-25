import { until } from "lit/directives/until.js";
import { translate as $l } from "@padloc/locale/src/translate";
import { Invite } from "@padloc/core/src/invite";
import { formatDateFromNow } from "../lib/util";
import { shared } from "../styles";
import { app } from "../globals";
import { alert } from "../lib/dialog";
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

    static styles = [
        shared,
        css`
            .invite-content {
                max-width: 27em;
            }

            #codeInput {
                --input-font-family: var(--font-family-mono);
            }

            .vertically-double-margined {
                margin-block: calc(2 * var(--spacing));
            }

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

        const title = html`<pl-button
            class="transparent skinny menu-button header-title"
            @click=${() => this.dispatchEvent(new CustomEvent("toggle-menu", { composed: true, bubbles: true }))}
        >
            <div class="half-margined horizontal spacing center-aligning layout text-left-aligning">
                <pl-icon icon="mail"></pl-icon>
                <div class="stretch ellipsis">${$l("Invite")}</div>
            </div>
        </pl-button>`;

        if (!this._invite) {
            return html` <div class="fullbleed vertical layout">
                <header class="padded spacing center-aligning horizontal layout">${title}</header>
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

        const { invitedBy } = this._invite;
        const name = invitedBy?.name?.trim();
        const [before, after] = (
            purpose === "confirm_membership"
                ? $l("{0} requested to confirm your membership with")
                : $l("{0} invited you to join")
        ).split("{0}");

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded spacing center-aligning horizontal layout">
                    ${title}

                    <div class="stretch"></div>
                    <div class="small tag ${status.class}">
                        <pl-icon icon="${status.icon}" class="inline"></pl-icon>
                        ${status.text}
                    </div>
                </header>

                <pl-scroller class="stretch">
                    <div class="center-aligning vertical layout fill-vertically">
                        <div class="invite-content padded vertically-double-margined">
                            <div class="large spacer"></div>

                            <div class="vertically-margined horizontally-padded text-centering">
                                ${before}
                                <strong class="block large bottom-margined">
                                    <pl-icon icon="user" class="inline"></pl-icon>
                                    ${invitedBy?.email ? name : name || "Someone"}
                                    ${invitedBy?.email
                                        ? html`<span class="semibold ${name ? "subtle" : ""}">${invitedBy.email}</span>`
                                        : null}
                                </strong>
                                ${after}
                            </div>

                            <div class="huge vertically-padded vertically-margined text-centering">
                                <pl-icon icon="org" class="inline"></pl-icon>
                                <span>${this._invite.org.name}</span>
                            </div>

                            ${accepted || expired
                                ? html`
                                      <div
                                          class="vertically-double-margined padded negative highlighted text-centering box"
                                      >
                                          ${accepted
                                              ? $l("You have already accepted this invite!")
                                              : $l("This invite has expired!")}
                                      </div>

                                      <pl-button class="vertically-margined transparent" @click=${() => this.go("")}>
                                          ${$l("Dismiss")}
                                      </pl-button>
                                  `
                                : html`
                                      <div class="vertically-double-margined horizontally-padded text-centering">
                                          ${$l(
                                              "Please enter the confirmation code provided to you by the Space owner!"
                                          )}
                                      </div>

                                      <pl-input
                                          id="codeInput"
                                          class="large vertically-double-margined"
                                          .label=${$l("Confirmation Code")}
                                          .placeholder=${$l("Enter confirmation code")}
                                      >
                                      </pl-input>

                                      <div class="vertically-margined evenly stretching spacing horizontal layout">
                                          <pl-button id="submitButton" class="primary" @click=${this._submit}>
                                              ${$l("Accept Invite")}
                                          </pl-button>
                                          <pl-button @click=${() => this.go("")} class="transparent">
                                              ${$l("Not Now")}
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
