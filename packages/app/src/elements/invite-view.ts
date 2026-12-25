import { stringToBase64 } from "@padloc/core/src/encoding";
import { until } from "lit/directives/until.js";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import { app } from "../globals";
import { alert, confirm } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { Button } from "./button";
import { renderInviteMessage, renderInviteStatus } from "./invite-templates";
import "./icon";
import "./scroller";
import "./spinner";
import { UnlockedOrg } from "@padloc/core/src/org";
import { UnlockedAccount } from "@padloc/core/src/account";
import { customElement, property, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";
import { checkFeatureDisabled } from "../lib/provisioning";

@customElement("pl-invite-view")
export class InviteView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/invites(?:\/([^\/]+))?/;

    @property()
    inviteId: string;

    @property()
    orgId: string;

    @state()
    _secret?: Promise<string>;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    private get _invite() {
        return this._org && this._org.getInvite(this.inviteId);
    }

    @query("#resendButton")
    private _resendButton: Button;

    @query("#deleteButton")
    private _deleteButton: Button;

    @query("#confirmButton")
    private _confirmButton: Button;

    handleRoute([orgId, inviteId]: [string, string]) {
        this.orgId = orgId;
        this.inviteId = inviteId;

        const org = this._org;
        if (!org?.isOwner(this.app.account!)) {
            this.redirect("");
            return;
        }

        const invite = this._invite;
        const account = app.account;
        if (!invite || invite.accepted || !account || account.locked) {
            this._secret = undefined;
            return;
        }

        this._secret = (async () => {
            await org.unlock(account as UnlockedAccount);
            await invite.unlock((org as UnlockedOrg).invitesKey);
            return invite.secret!;
        })();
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

    private async _delete() {
        if (this._deleteButton.state === "loading") {
            return;
        }

        if (
            !(await confirm($l("Are you sure you want to delete this invite?"), $l("Delete"), $l("Cancel"), {
                title: $l("Delete Invite"),
                type: "destructive",
            }))
        ) {
            return;
        }

        this._deleteButton.start();
        try {
            await app.deleteInvite(this._invite!);
            this._deleteButton && this._deleteButton.success();
            this.go(`orgs/${this.orgId}/invites`);
        } catch (e) {
            this._deleteButton && this._deleteButton.fail();
            alert(e.message, { title: $l("Couldn’t Delete Invite"), type: "warning" });
        }
    }

    private async _resend() {
        if (!this._invite || !this._org || this._resendButton.state === "loading") {
            return;
        }
        this._resendButton.start();
        let org = this._org!;
        try {
            this._resendButton?.success();
            const newInvite = (await app.createInvites(org, [this._invite.email], this._invite.purpose))[0];
            this.go(`orgs/${this.orgId}/invites/${newInvite.id}`, undefined, true);
        } catch (e) {
            this._resendButton?.fail();
            alert(e.message, { title: $l("Couldn’t Resend Invite"), type: "warning" });
        }
    }

    private async _confirm() {
        if (checkFeatureDisabled(app.getOrgFeatures(this._org!).addMember, this._org!.isOwner(app.account!))) {
            return;
        }

        if (this._confirmButton.state === "loading") {
            return;
        }
        this._confirmButton.start();
        try {
            const member = await app.confirmInvite(this._invite!);
            this._confirmButton && this._confirmButton.success();
            alert($l("{0} was successfully added to your Space!", member.name || member.email), {
                title: $l("Member Added"),
                type: "success",
            });
            this.go(`orgs/${this.orgId}/members/${stringToBase64(member.email)}`);
        } catch (e) {
            this._confirmButton && this._confirmButton.fail();
            alert(e.message, { title: $l("Couldn’t Confirm Invite"), type: "warning" });
            throw e;
        }
    }

    render() {
        const invite = this._invite;
        if (!invite) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout subtle">
                    <pl-icon icon="mail" class="enormous thin"></pl-icon>

                    <div>${$l("No invite selected.")}</div>
                </div>
            `;
        }

        const { email, expired, accepted, purpose } = invite;

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(`orgs/${this.orgId}/invites`)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="padded stretch collapse horizontal layout spacing">
                        <pl-icon class="header-title" icon="mail"></pl-icon>
                        <div class="header-title ellipsis">${$l("Invite")}</div>
                    </div>
                    ${renderInviteStatus(invite)}
                </header>

                <pl-scroller class="stretch">
                    <div class="vertically-margined double-padded">
                        ${accepted
                            ? html`
                                  <div class="double-margined text-centering break-words">
                                      ${renderInviteMessage(
                                          purpose === "confirm_membership"
                                              ? $l("{0} confirmed their membership in")
                                              : $l("{0} accepted your invite to join"),
                                          invite.invitee.name,
                                          email
                                      )}
                                      <div class="huge top-margined">
                                          <pl-icon icon="org" class="inline"></pl-icon>
                                          ${this._org!.name}
                                      </div>
                                  </div>
                              `
                            : html`
                                  <div class="margined text-centering">
                                      ${purpose === "confirm_membership"
                                          ? $l("A membership confirmation request was sent to:")
                                          : $l("An invite was sent to:")}
                                  </div>

                                  <div class="bold large text-centering">${email}</div>

                                  <div class="double-margined text-centering">
                                      ${$l(
                                          "They will also need the following confirmation code, which " +
                                              "you should communicate to them separately:"
                                      )}
                                  </div>

                                  <div class="giant centering margined padded layout mono">
                                      <div>${until(this._secret, html` <pl-spinner active></pl-spinner> `)}</div>
                                  </div>
                              `}

                        <div class="vertically-margined stretching spacing horizontal layout">
                            ${accepted
                                ? html`
                                      <pl-button
                                          ?disabled=${expired}
                                          id="confirmButton"
                                          class="tap primary"
                                          @click=${() => this._confirm()}
                                      >
                                          <pl-icon icon="invite" class="right-margined"></pl-icon>

                                          <div>
                                              ${purpose === "confirm_membership" ? $l("Confirm") : $l("Add Member")}
                                          </div>
                                      </pl-button>
                                  `
                                : html`
                                      <pl-button id="resendButton" class="tap" @click=${() => this._resend()}>
                                          <pl-icon icon="mail" class="right-margined"></pl-icon>

                                          <div>${$l("Resend")}</div>
                                      </pl-button>
                                  `}

                            <pl-button id="deleteButton" class="tap negative" @click=${() => this._delete()}>
                                <pl-icon icon="delete" class="right-margined"></pl-icon>

                                <div>${$l("Delete")}</div>
                            </pl-button>
                        </div>
                    </div>
                </pl-scroller>
            </div>
        `;
    }
}
