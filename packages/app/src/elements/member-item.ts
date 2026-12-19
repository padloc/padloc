import { orgRowStyles } from "./org-row-styles";
import { Org, OrgMember, OrgMemberStatus, OrgRole } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import "./icon";
import { customElement, property } from "lit/decorators.js";
import { css, html, LitElement } from "lit";

@customElement("pl-member-item")
export class MemberItem extends LitElement {
    @property({ attribute: false })
    member: OrgMember;

    @property({ attribute: false })
    org: Org;

    @property({ type: Boolean, attribute: "hide-info" })
    hideInfo: boolean = false;

    static styles = [
        shared,
        orgRowStyles,
        css`
            :host([compact]) .row-details {
                flex-wrap: nowrap;
                overflow-x: auto;
                scrollbar-width: none;
                min-height: 1.4em;
                white-space: nowrap;
            }
        `,
    ];

    render() {
        const isAdmin = this.member.role === OrgRole.Admin;
        const isOwner = this.member.role === OrgRole.Owner;
        const isProvisioned = this.member.status === OrgMemberStatus.Provisioned;
        const isSuspended = this.org?.isSuspended(this.member);
        const groups = this.org?.getGroupsForMember(this.member) || [];

        return html`
            <div class="spacing horizontal center-aligning horizontal layout">
                <pl-icon
                    class="large ${isOwner ? "org-owner" : isAdmin ? "highlight" : ""}"
                    icon=${isOwner ? "owner" : isAdmin ? "admin" : "user"}
                    role="img"
                    aria-label=${isOwner ? $l("Owner") : isAdmin ? $l("Admin") : $l("Member")}
                ></pl-icon>

                <div class="stretch collapse">
                    <div class="semibold ellipsis">
                        ${this.hideInfo ? this.member.email : this.member.name.trim() || this.member.email}
                    </div>
                    ${this.hideInfo
                        ? html`<div class="small top-half-margined ellipsis">${this.member.name}</div>`
                        : html` <div class="small row-details" title=${groups.map((g) => g.name).join(", ")}>
                              ${isProvisioned
                                  ? html`<span class="subtle">${$l("Provisioned")}</span>`
                                  : isSuspended
                                  ? html`<span class="warning">${$l("Suspended")}</span>`
                                  : ""}
                              ${groups.map(
                                  (group) =>
                                      html`<span style="color: var(--button-color)"
                                          ><pl-icon icon="group" class="inline"></pl-icon> ${group.name}</span
                                      >`
                              )}
                          </div>`}
                </div>
            </div>
        `;
    }
}
