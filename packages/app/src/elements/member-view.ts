import { base64ToString } from "@padloc/core/src/encoding";
import { OrgRole, OrgMemberStatus } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import { app } from "../globals";
import { MembershipEdits } from "../lib/membership-edits";
import { alert, confirm } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { Button } from "./button";
import "./icon";
import "./vault-item";
import "./scroller";
import "./popover";
import "./list";
import { accessStyles, accessTabs, directoryLabel, membershipList, groupDetails, vaultAccess } from "./org-access";
import { orgTabStyles } from "./pill-group";
import { customElement, property, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";
@customElement("pl-member-view")
export class MemberView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/members(?:\/([^\/]+))?/;

    @property()
    email: string;

    @property()
    orgId: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    private get _member() {
        return this._org && this._org.getMember({ email: this.email });
    }

    @query("#saveButton")
    private _saveButton: Button;

    @state()
    private _vaults: { id: string; readonly: boolean }[] = [];

    private readonly _groupEdits = new MembershipEdits(
        () => this._org?.getGroupsForMember({ email: this.email }).map((g) => g.name) || [],
        () => (this._member ? this._org!.groups.filter((g) => !g.directoryManaged).map((g) => g.name) : [])
    );

    @state()
    private _tab: "groups" | "vaults" = "groups";

    async handleRoute([orgId, email]: [string, string]) {
        this.orgId = orgId;
        this.email = email && base64ToString(email);
        this.clearChanges();
    }

    private _getCurrentVaults() {
        return (this._org && this._member && this._member.vaults.map((v) => ({ ...v }))) || [];
    }

    protected stateChanged() {
        this._groupEdits.reconcile();
        super.stateChanged();
    }

    get hasChanges() {
        if (!this._org || !this._member) {
            return false;
        }

        const currentVaults = this._getCurrentVaults();
        const hasVaultsChanged =
            this._vaults.length !== currentVaults.length ||
            this._vaults.some((vault) => {
                const other = currentVaults.find((v) => v.id === vault.id);
                return !other || other.readonly !== vault.readonly;
            });

        return hasVaultsChanged || this._groupEdits.hasChanges;
    }

    async clearChanges(): Promise<void> {
        this._groupEdits.clear();
        this._vaults = this._getCurrentVaults();
    }

    private _renderGroups(selected: Set<string>) {
        const org = this._org!;
        if (!org.groups.some((g) => !g.directoryManaged || selected.has(g.name)))
            return html`<div class="double-padded subtle text-centering">${$l("No groups available.")}</div>`;
        const names = new Map(org.vaults.map((v) => [v.id, v.name]));
        return membershipList(
            org.groups,
            (g) => g.name,
            selected,
            $l("Add to group"),
            (g, active) => (active ? $l("Remove from {0}", g.name) : $l("Add to {0}", g.name)),
            (g) => groupDetails(g, names),
            (g, add) => {
                this._groupEdits.set(g.name, add);
                this.requestUpdate();
            },
            (g) => !g.directoryManaged
        );
    }

    private async _save() {
        if (this._saveButton.state === "loading") {
            return;
        }

        this._saveButton.start();

        try {
            await app.updateMember(this._org!, this._member!, {
                vaults: [...this._vaults],
                groups: this._groupEdits.hasChanges ? [...this._groupEdits.selected] : undefined,
            });
            this._saveButton?.success();
            this.stateChanged();
        } catch (e) {
            this._saveButton?.fail();
            alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                title: $l("Couldn’t Save Member"),
                type: "warning",
            });
        }
    }

    private async _removeMember() {
        const confirmed = await confirm(
            $l("Are you sure you want to remove this member from this Space?"),
            $l("Remove"),
            $l("Cancel"),
            {
                type: "destructive",
                title: $l("Remove Member"),
            }
        );

        if (confirmed) {
            this._saveButton.start();

            try {
                await app.removeMember(this._org!, this._member!);
                this.go(`orgs/${this.orgId}/members`);

                this._saveButton.success();
            } catch (e) {
                this._saveButton.fail();
                alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                    title: $l("Couldn’t Remove Member"),
                    type: "warning",
                });
            }
        }
    }

    private async _makeAdmin() {
        const confirmed = await confirm(
            $l(
                "Are you sure you want to make this member an admin? " +
                    "Admins can manage vaults, groups and permissions."
            ),
            $l("Make Admin"),
            $l("Cancel"),
            { title: $l("Make Admin"), icon: "admin" }
        );

        if (confirmed) {
            this._saveButton.start();

            try {
                await app.updateMember(this._org!, this._member!, { role: OrgRole.Admin });
                this._saveButton.success();
                this.requestUpdate();
            } catch (e) {
                this._saveButton.fail();
                alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                    title: $l("Couldn’t Make Admin"),
                    type: "warning",
                });
            }
        }
    }

    private async _makeOwner() {
        const member = this._member!;
        const confirmed = await confirm(
            $l("Are you sure you want to transfer this Space's ownership to {0}?", member.name || member.email),
            $l("Make Owner"),
            $l("Cancel"),
            { title: $l("Transfer Ownership"), icon: "owner" }
        );
        if (confirmed) {
            this._saveButton.start();

            try {
                await app.transferOwnership(this._org!, member);
                this._saveButton.success();
                this.requestUpdate();
                alert($l("Ownership of the Space was transferred successfully!"), {
                    title: $l("Ownership Transferred"),
                    type: "success",
                });
            } catch (e) {
                this._saveButton.fail();
                alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                    title: $l("Ownership Transfer Failed"),
                    type: "warning",
                });
            }
        }
    }

    private async _removeAdmin() {
        const confirmed = await confirm(
            $l("Are you sure you want to remove this member as admin?"),
            $l("Remove Admin"),
            $l("Cancel"),
            { title: $l("Remove Admin Role"), icon: "admin", type: "destructive" }
        );

        if (confirmed) {
            this._saveButton.start();

            try {
                await app.updateMember(this._org!, this._member!, { role: OrgRole.Member });
                this._saveButton.success();
                this.requestUpdate();
            } catch (e) {
                this._saveButton.fail();
                alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                    title: $l("Couldn’t Remove Admin Role"),
                    type: "warning",
                });
            }
        }
    }

    private async _suspendMember() {
        const confirmed = await confirm(
            $l("Are you sure you want to suspend this member?"),
            $l("Suspend Member"),
            $l("Cancel"),
            { title: $l("Suspend Member"), icon: "user-times", type: "destructive" }
        );

        if (confirmed) {
            this._saveButton.start();

            try {
                await app.updateMember(this._org!, this._member!, { status: OrgMemberStatus.Suspended });
                this._saveButton.success();
                this.requestUpdate();
            } catch (e) {
                this._saveButton.fail();
                alert(e.message || $l("Something went wrong while processing your request. Please try again later!"), {
                    title: $l("Couldn’t Suspend Member"),
                    type: "warning",
                });
            }
        }
    }

    private async _unsuspendMember() {
        const [invite] = await app.createInvites(this._org!, [this._member!.email], "confirm_membership");
        this.go(`orgs/${this.orgId}/invites/${invite.id}`);
    }

    static styles = [
        shared,
        orgTabStyles,
        accessStyles,
        css`
            .member-actions {
                align-self: flex-start;
                margin-top: -0.15em;
            }
            @media (max-width: 800px) {
                .member-info {
                    margin-top: 0.18em;
                }
                .member-actions {
                    margin-top: 0;
                }
            }
            .member-email {
                overflow-wrap: anywhere;
            }
            :host {
                position: relative;
                background: var(--color-background);
            }
        `,
    ];

    render() {
        const org = this._org;
        const member = this._member;

        if (!org || !member) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout subtle">
                    <pl-icon icon="user" class="enormous thin"></pl-icon>

                    <div>${$l("No member selected.")}</div>
                </div>
            `;
        }

        const selectedGroups = this._groupEdits.selected;
        const accountIsOwner = org.isOwner(app.account!);
        const accountIsAdmin = org.isAdmin(app.account!);
        const isAdmin = org.isAdmin(member);
        const isOwner = org.isOwner(member);
        const isSuspended = org.isSuspended(member);

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(`orgs/${this.orgId}/members`)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="member-info padded stretch collapse horizontal layout spacing">
                        <pl-icon
                            icon=${isOwner ? "owner" : isAdmin ? "admin" : "user"}
                            class="header-title ${isOwner ? "org-owner" : isAdmin ? "highlight" : ""}"
                        ></pl-icon>
                        <div class="stretch collapse">
                            <div class="header-title ellipsis">${member.name || member.email}</div>
                            ${member.name
                                ? html`<div class="small top-half-margined member-email">${member.email}</div>`
                                : ""}
                            ${member.directoryManaged
                                ? html`<div class="small top-half-margined">${directoryLabel()}</div>`
                                : ""}
                            ${isOwner || isAdmin
                                ? html`<div
                                      class="small semibold top-half-margined ${isOwner ? "org-owner" : "highlight"}"
                                  >
                                      ${isOwner ? $l("Owner") : $l("Admin")}
                                  </div>`
                                : ""}
                            ${isSuspended
                                ? html`<div class="small top-half-margined warning">${$l("Suspended")}</div>`
                                : ""}
                        </div>
                    </div>

                    <pl-button class="transparent member-actions" ?hidden=${isOwner || !accountIsOwner}>
                        <pl-icon icon="more"></pl-icon>
                    </pl-button>

                    <pl-popover hide-on-click hide-on-leave>
                        <pl-list>
                            <div
                                class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                ?hidden=${member.directoryManaged}
                                @click=${this._removeMember}
                            >
                                <pl-icon icon="delete"></pl-icon>
                                <div class="ellipsis">${$l("Remove")}</div>
                            </div>

                            ${!isSuspended
                                ? html`
                                      <div
                                          class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          @click=${this._suspendMember}
                                      >
                                          <pl-icon icon="forbidden"></pl-icon>
                                          <div class="ellipsis">${$l("Suspend")}</div>
                                      </div>
                                  `
                                : html`
                                      <div
                                          class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          ?hidden=${!isSuspended || member.directorySuspended}
                                          @click=${this._unsuspendMember}
                                      >
                                          <pl-icon icon="user-check"></pl-icon>
                                          <div class="ellipsis">${$l("Unsuspend")}</div>
                                      </div>
                                  `}
                            ${!isAdmin
                                ? html`
                                      <div
                                          class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          @click=${this._makeAdmin}
                                      >
                                          <pl-icon icon="admin"></pl-icon>
                                          <div class="ellipsis">${$l("Make Admin")}</div>
                                      </div>
                                  `
                                : html`
                                      <div
                                          class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          ?hidden=${!isAdmin}
                                          @click=${this._removeAdmin}
                                      >
                                          <pl-icon icon="user-times"></pl-icon>
                                          <div class="ellipsis">${$l("Remove Admin")}</div>
                                      </div>
                                  `}
                            ${accountIsOwner && !isOwner
                                ? html`
                                      <div
                                          class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                          @click=${this._makeOwner}
                                      >
                                          <pl-icon icon="owner"></pl-icon>
                                          <div class="ellipsis">${$l("Make Owner")}</div>
                                      </div>
                                  `
                                : ""}
                        </pl-list>
                    </pl-popover>
                </header>

                ${accessTabs<"groups" | "vaults">(
                    $l("Member access"),
                    ["groups", "vaults"],
                    this._tab,
                    (tab) => {
                        if (this._tab !== tab) {
                            this._tab = tab;
                            this.shadowRoot!.getElementById("access")!.scrollTop = 0;
                        }
                    },
                    this._tab === "groups"
                        ? this._renderGroups(selectedGroups)
                        : vaultAccess(
                              org,
                              this._vaults,
                              org.groups.filter((g) => selectedGroups.has(g.name)),
                              (vaults) => (this._vaults = vaults)
                          )
                )}
                <div class="padded horizontal spacing evenly stretching layout" ?hidden=${!this.hasChanges}>
                    <pl-button
                        class="primary"
                        id="saveButton"
                        ?disabled=${!accountIsAdmin || !this.hasChanges}
                        @click=${this._save}
                    >
                        ${$l("Save")}
                    </pl-button>

                    <pl-button @click=${this.clearChanges}> ${this.hasChanges ? $l("Cancel") : $l("Close")} </pl-button>
                </div>
            </div>
        `;
    }
}
