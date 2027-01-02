import { Group, OrgMember } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import { app } from "../globals";
import { MembershipEdits } from "../lib/membership-edits";
import { alert, confirm } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { Button } from "./button";
import "./icon";
import "./member-item";
import { VirtualList } from "./virtual-list";
import "./virtual-list";
import { repeat } from "lit/directives/repeat.js";
import "./vault-item";
import "./scroller";
import "./popover";
import "./list";
import { Input } from "./input";
import { orgTabStyles } from "./pill-group";
import {
    accessStyles,
    accessTabs,
    directoryLabel,
    memberHeading,
    memberToolbar,
    membershipRow,
    vaultAccess,
} from "./org-access";
import { css, html, LitElement } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";

@customElement("pl-group-view")
export class GroupView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/groups(?:\/([^\/]+))?/;

    @property()
    groupId: string;

    @property()
    orgId: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    private get _group() {
        if (this.groupId === "new") {
            return new Group();
        }
        return this._org?.getGroupById(this.groupId);
    }

    @query("#saveButton")
    private _saveButton: Button;

    @query("#nameInput")
    private _nameInput: Input;

    @state()
    private _vaults: { id: string; readonly: boolean }[] = [];

    private readonly _memberEdits = new MembershipEdits(
        () => this._group?.members.map((m) => m.email) || [],
        () => (this._group && !this._group.directoryManaged ? this._org!.members.map((m) => m.email) : [])
    );

    @state() private _tab: "members" | "vaults" = "members";

    @state() private _search = "";

    @state() private _searching = false;

    private async _toggleSearch() {
        this._searching = !this._searching;
        this._search = "";
        await this.updateComplete;
        if (this._searching) this.shadowRoot?.querySelector<Input>("#memberSearch")?.focus();
    }

    async handleRoute([orgId, groupId]: [string, string]) {
        if (this.orgId !== orgId || this.groupId !== groupId) {
            this._search = "";
            this._searching = false;
        }
        this.orgId = orgId;
        this.groupId = groupId;
        await this.updateComplete;
        this.clearChanges();
        if (groupId === "new") {
            this._nameInput.focus();
        }
    }

    private _getCurrentVaults() {
        return (this._org && this._group && this._group.vaults.map((v) => ({ ...v }))) || [];
    }

    private get _members(): Group["members"] {
        const selected = this._memberEdits.selected;
        return this._org!.members.filter((m) => selected.has(m.email)).map(({ email, accountId }) => ({
            email,
            accountId,
        }));
    }

    private _lastName = "";

    protected stateChanged() {
        const group = this._group;
        const list = `orgs/${this.orgId}/groups`;
        if (this.active && this.groupId && !group && this._org && this.router.path === `${list}/${this.groupId}`) {
            this.redirect(list);
        }

        this._memberEdits.reconcile();
        if (group && this._nameInput) {
            // Follow remote renames without overwriting a local name edit.
            if (group.directoryManaged || this._nameInput.value === this._lastName) this._nameInput.value = group.name;
            this._lastName = group.name;
        }
        super.stateChanged();
    }

    get hasChanges() {
        if (!this._org || !this._group || !this._nameInput) {
            return false;
        }

        const hasNameChanged = this._nameInput.value !== this._group!.name;

        const currentVaults = this._getCurrentVaults();
        const hasVaultsChanged =
            this._vaults.length !== currentVaults.length ||
            this._vaults.some((vault) => {
                const other = currentVaults.find((v) => v.id === vault.id);
                return !other || other.readonly !== vault.readonly;
            });

        return hasNameChanged || hasVaultsChanged || this._memberEdits.hasChanges;
    }

    clearChanges() {
        this._memberEdits.clear();
        this._vaults = this._getCurrentVaults();
        this._lastName = this._group?.name || "";
        if (this._nameInput) this._nameInput.value = this._lastName;
    }

    private _cancel() {
        this.clearChanges();
        if (this.groupId === "new") {
            this.go(`orgs/${this.orgId}/groups`);
        }
    }

    @state()
    private _headingVisible = false;

    private _memberHeading = memberHeading((visible) => (this._headingVisible = visible));

    private _renderMembers(selected: Set<string>) {
        const org = this._org!;
        const managed = this._group!.directoryManaged;
        const query = this._search.trim().toLowerCase();
        const joined: OrgMember[] = [];
        const available: OrgMember[] = [];
        for (const m of org.members) {
            if (managed && !selected.has(m.email)) continue;
            if (query && !m.name.toLowerCase().includes(query) && !m.email.toLowerCase().includes(query)) continue;
            (selected.has(m.email) ? joined : available).push(m);
        }
        const rows = available.length ? [...joined, "heading" as const, ...available] : joined;
        const renderRow = (member: OrgMember | "heading", index: number) => {
            if (member === "heading")
                return html`<div class="member-row horizontally-padded">${this._memberHeading()}</div>`;
            const { email } = member;
            const active = selected.has(email);
            const details = html`<pl-member-item
                compact
                class="stretch collapse"
                .member=${member}
                .org=${org}
            ></pl-member-item>`;
            return html`<div
                class="member-row horizontally-padded ${index && rows[index - 1] !== "heading" ? "divided" : ""}"
            >
                ${membershipRow(
                    details,
                    active,
                    active ? $l("Remove {0} from group", email) : $l("Add {0} to group", email),
                    managed
                        ? undefined
                        : () => {
                              this._memberEdits.set(email, !active);
                              this.requestUpdate();
                          }
                )}
            </div>`;
        };
        return html`
            ${memberToolbar(
                selected.size,
                this._searching,
                this._search,
                this._toggleSearch,
                (value) => (this._search = value),
                !!available.length,
                !!managed || this._headingVisible,
                () =>
                    this.shadowRoot
                        ?.querySelector<VirtualList<OrgMember | "heading">>("pl-virtual-list")
                        ?.scrollToIndex(joined.length)
            )}
            ${rows.length
                ? repeat(
                      [query],
                      (q) => q,
                      () =>
                          html`<pl-virtual-list
                              class="stretch collapse"
                              itemSelector=".membership-action"
                              .data=${rows}
                              .renderItem=${renderRow}
                          ></pl-virtual-list>`
                  )
                : html`<div class="double-padded subtle text-centering">${$l("Nothing Found")}</div>`}
        `;
    }

    private async _save() {
        if (this._saveButton.state === "loading") {
            return;
        }

        if (!this._nameInput.value) {
            await alert($l("Please enter a Group name!"), { type: "warning", title: $l("Group name required!") });
            this._nameInput.focus();
            return;
        }

        const { orgId, groupId } = this;
        const button = this._saveButton;
        button.start();

        try {
            if (this.groupId === "new") {
                const group = await app.createGroup(this._org!, this._nameInput.value, this._members, [
                    ...this._vaults,
                ]);
                button.success();
                if (this.orgId === orgId && this.groupId === groupId) {
                    this.go(`orgs/${orgId}/groups/${group.id}`, undefined, true, true);
                }
            } else {
                const group = this._group!;
                await app.updateGroup(this._org!, group, {
                    name: this._nameInput.value !== group.name ? this._nameInput.value : undefined,
                    members: this._memberEdits.hasChanges ? this._members : undefined,
                    vaults: [...this._vaults],
                });
                button.success();
                if (this.orgId === orgId && this.groupId === groupId) this.clearChanges();
            }

            this.stateChanged();
        } catch (e) {
            button.fail();
            alert(typeof e === "string" ? e : e.message || $l("Something went wrong. Please try again later!"), {
                title: $l("Couldn’t Save Group"),
                type: "warning",
            });
            throw e;
        }
    }

    private async _removeGroup() {
        const { orgId, groupId } = this;
        const button = this._saveButton;
        const confirmed = await confirm(
            $l("Are you sure you want to remove this group from this Space?"),
            $l("Remove"),
            $l("Cancel"),
            {
                type: "destructive",
                title: $l("Remove Group"),
                icon: "delete",
            }
        );

        if (confirmed && this.orgId === orgId && this.groupId === groupId) {
            button.start();
            try {
                await app.updateOrg(orgId, async (org) => {
                    org.groups = org.groups.filter((group) => group.id !== groupId);
                });
                button.success();
                this.stateChanged();
            } catch (e) {
                button.fail();
                throw e;
            }
        }
    }

    private async _duplicateGroup() {
        const group = await app.createGroup(
            this._org!,
            `${this._group!.name} (copy)`,
            [...this._group!.members],
            [...this._group!.vaults]
        );
        this.go(`orgs/${this._org!.id}/groups/${group.id}`);
    }

    // private async _updateVaultPermissions(_vault: { id: string; readonly: boolean }, _e: Event) {
    //     // const select = e.target as Select<string>;
    // }

    static styles = [
        shared,
        orgTabStyles,
        accessStyles,
        css`
            #nameInput[readonly] {
                --input-padding: 0;
                --input-border-width: 0;
                line-height: inherit;
            }

            :host {
                position: relative;
                background: var(--color-background);
            }
        `,
    ];

    render() {
        const org = this._org;
        const group = this._group;

        if (!org || !group) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout subtle">
                    <pl-icon icon="group" class="enormous thin"></pl-icon>

                    <div>${$l("No group selected.")}</div>
                </div>
            `;
        }

        const selected = this._memberEdits.selected;
        const accountIsAdmin = org.isAdmin(app.account!);

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(`orgs/${this.orgId}/groups`)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div
                        class="stretch collapse horizontal spacing layout ${group.directoryManaged
                            ? "padded"
                            : "center-aligning"}"
                    >
                        <pl-icon
                            class="header-title ${group.directoryManaged ? "" : "left-margined"}"
                            icon="group"
                        ></pl-icon>
                        <div class="stretch collapse">
                            <pl-input
                                class="transparent header-title ${group.directoryManaged ? "" : "skinny"}"
                                .placeholder=${$l("Enter Group Name")}
                                id="nameInput"
                                .readonly=${!!group.directoryManaged}
                                @input=${() => this.requestUpdate()}
                            ></pl-input>
                            ${group.directoryManaged
                                ? html`<div class="small top-half-margined">${directoryLabel()}</div>`
                                : ""}
                        </div>
                    </div>

                    <pl-button
                        class="transparent left-margined"
                        ?hidden=${!accountIsAdmin || this.groupId === "new" || group.directoryManaged}
                    >
                        <pl-icon icon="more"></pl-icon>
                    </pl-button>

                    <pl-popover hide-on-click hide-on-leave>
                        <pl-list>
                            <div
                                class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                @click=${() => {
                                    this._nameInput.focus();
                                    this._nameInput.selectAll();
                                }}
                            >
                                <pl-icon icon="edit"></pl-icon>
                                <div class="ellipsis">${$l("Rename")}</div>
                            </div>
                            <div
                                class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                @click=${this._removeGroup}
                            >
                                <pl-icon icon="delete"></pl-icon>
                                <div class="ellipsis">${$l("Delete")}</div>
                            </div>
                            <div
                                class="small popover-padded list-item center-aligning spacing horizontal layout hover click"
                                @click=${this._duplicateGroup}
                            >
                                <pl-icon icon="copy"></pl-icon>
                                <div class="ellipsis">${$l("Duplicate")}</div>
                            </div>
                        </pl-list>
                    </pl-popover>
                </header>

                ${accessTabs<"members" | "vaults">(
                    $l("Group access"),
                    ["members", "vaults"],
                    this._tab,
                    (tab) => {
                        if (this._tab !== tab) {
                            this._tab = tab;
                            this.shadowRoot!.getElementById("access")!.scrollTop = 0;
                        }
                    },
                    this._tab === "members"
                        ? this._renderMembers(selected)
                        : vaultAccess(org, this._vaults, [], (vaults) => (this._vaults = vaults)),
                    { scroll: this._tab !== "members" }
                )}

                <div
                    class="padded horizontal spacing evenly stretching layout"
                    ?hidden=${this.groupId !== "new" && !this.hasChanges}
                >
                    <pl-button
                        class="primary"
                        id="saveButton"
                        ?disabled=${!this._nameInput?.value ||
                        (!group.directoryManaged && !selected.size && !this._vaults.length)}
                        @click=${this._save}
                    >
                        ${$l("Save")}
                    </pl-button>

                    <pl-button @click=${this._cancel}> ${$l("Cancel")} </pl-button>
                </div>
            </div>
        `;
    }
}
