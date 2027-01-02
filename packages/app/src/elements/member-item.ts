import { directoryMarker } from "./org-access";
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

    @property({ attribute: false })
    groupAccess?: ReadonlyMap<string, { readonly: boolean }>;

    @property({ attribute: false })
    editedVault?: { id: string; name: string; direct?: { readonly: boolean } };

    static styles = [
        shared,
        orgRowStyles,
        css`
            :host([compact]) .row-details {
                display: block;
                overflow: hidden;
                text-overflow: ellipsis;
                min-height: 1.4em;
                white-space: nowrap;
            }

            :host([compact]) .row-details > span + span {
                margin-inline-start: 0.6em;
            }
        `,
    ];

    render() {
        const isAdmin = this.member.role === OrgRole.Admin;
        const isOwner = this.member.role === OrgRole.Owner;
        const isProvisioned = this.member.status === OrgMemberStatus.Provisioned;
        const isSuspended = this.org?.isSuspended(this.member);
        const groups = this.org?.getGroupsForMember(this.member) || [];

        const vaults = this.member.vaults.flatMap(({ id, readonly }) => {
            if (id === this.editedVault?.id) return [];
            const vault = this.org.vaults.find((v) => v.id === id);
            return vault ? [{ name: vault.name, readonly }] : [];
        });
        if (this.editedVault?.direct) {
            vaults.unshift({ name: this.editedVault.name, readonly: this.editedVault.direct.readonly });
        }
        const assignments = [
            ...groups.map(({ name }) => ({ name, grant: this.groupAccess?.get(name) })),
            ...vaults.map((vault) => ({ name: vault.name, grant: vault })),
        ];

        return html`
            <div class="spacing horizontal layout">
                <pl-icon
                    class="header-title row-icon ${isOwner ? "org-owner" : isAdmin ? "highlight" : ""}"
                    icon=${isOwner ? "owner" : isAdmin ? "admin" : "user"}
                    role="img"
                    aria-label=${isOwner ? $l("Owner") : isAdmin ? $l("Admin") : $l("Member")}
                ></pl-icon>

                <div class="stretch collapse">
                    <div class="semibold ellipsis">
                        ${this.member.name.trim() || this.member.email} ${directoryMarker(this.member.directoryManaged)}
                    </div>
                    <div class="small row-details" title=${assignments.map((g) => g.name).join(", ")}>
                        ${isProvisioned
                            ? html`<span class="subtle">
                                  <pl-icon class="inline" icon="mail" aria-hidden="true"></pl-icon>
                                  ${$l("Provisioned")}
                              </span>`
                            : isSuspended
                            ? html`<span class="warning">${$l("Suspended")}</span>`
                            : ""}
                        ${!assignments.length
                            ? html`<span class="subtle"
                                  ><pl-icon class="inline" icon="hide"></pl-icon> ${$l("No access")}</span
                              >`
                            : ""}
                        ${assignments.map(({ name, grant }) => {
                            const color = !grant
                                ? "var(--button-color)"
                                : grant.readonly
                                ? "var(--access-read-color)"
                                : "var(--access-write-color)";
                            const label = !grant ? $l("Group") : grant.readonly ? $l("Read") : $l("Write");
                            return html`<span style="color: ${color}">
                                <pl-icon
                                    class="inline"
                                    role="img"
                                    aria-label=${label}
                                    icon=${!grant ? "group" : grant.readonly ? "show" : "edit"}
                                ></pl-icon>
                                ${name}
                            </span>`;
                        })}
                    </div>
                </div>
            </div>
        `;
    }
}
