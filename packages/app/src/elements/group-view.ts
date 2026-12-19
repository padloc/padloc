import { Group, OrgMember } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import { app } from "../globals";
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
import { accessStyles, accessTabs, memberToolbar, vaultAccess } from "./org-access";
import { css, html, LitElement } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { AccountID } from "@padloc/core/src/account";

@customElement("pl-group-view")
export class GroupView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/groups(?:\/([^\/]+))?/;

    @property()
    groupName: string;

    @property()
    orgId: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    private get _group() {
        if (this.groupName === "new") {
            return new Group();
        }
        return this._org && this._org.groups.find((g) => g.name === this.groupName);
    }

    @query("#saveButton")
    private _saveButton: Button;

    @query("#nameInput")
    private _nameInput: Input;

    @state()
    private _vaults: { id: string; readonly: boolean }[] = [];

    @state()
    private _members: { email: string; accountId?: AccountID }[] = [];

    @state() private _tab: "members" | "vaults" = "members";

    @state() private _search = "";

    @state() private _searching = false;

    private async _toggleSearch() {
        this._searching = !this._searching;
        this._search = "";
        await this.updateComplete;
        if (this._searching) this.shadowRoot?.querySelector<Input>("#memberSearch")?.focus();
    }

    async handleRoute([orgId, groupName]: [string, string]) {
        if (this.orgId !== orgId || this.groupName !== decodeURIComponent(groupName || "")) {
            this._search = "";
            this._searching = false;
        }
        this.orgId = orgId;
        this.groupName = groupName && decodeURIComponent(groupName);
        await this.updateComplete;
        this.clearChanges();
        if (groupName === "new") {
            this._nameInput.focus();
        }
    }

    private _getCurrentVaults() {
        return (this._org && this._group && this._group.vaults.map((v) => ({ ...v }))) || [];
    }

    private _getCurrentMembers() {
        return (this._org && this._group && this._group.members.map((m) => ({ ...m }))) || [];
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

        const currentMembers = this._getCurrentMembers();
        const hasMembersChanged =
            this._members.length !== currentMembers.length ||
            this._members.some((member) => !currentMembers.some((m) => m.email === member.email));

        return hasNameChanged || hasVaultsChanged || hasMembersChanged;
    }

    clearChanges() {
        this._members = this._getCurrentMembers();
        this._vaults = this._getCurrentVaults();
        this._nameInput && (this._nameInput.value = (this._group && this._group.name) || "");
    }

    private _cancel() {
        this.clearChanges();
        if (this.groupName === "new") {
            this.go(`orgs/${this.orgId}/groups`);
        }
    }

    private _renderMembers() {
        const org = this._org!;
        const query = this._search.trim().toLowerCase();
        const selected = new Set(this._members.map((m) => m.email));
        const joined: OrgMember[] = [];
        const available: OrgMember[] = [];
        for (const m of org.members) {
            if (query && !m.name.toLowerCase().includes(query) && !m.email.toLowerCase().includes(query)) continue;
            (selected.has(m.email) ? joined : available).push(m);
        }
        const rows = available.length ? [...joined, "heading" as const, ...available] : joined;
        const renderRow = (member: OrgMember | "heading", index: number) => {
            if (member === "heading")
                return html`<div class="member-row horizontally-padded">
                    <h2 class="padded uppercase semibold section-title">
                        <pl-icon icon="add" class="inline" aria-hidden="true"></pl-icon> ${$l("Add members")}
                    </h2>
                </div>`;
            const { email, accountId } = member;
            const details = html`<pl-member-item
                compact
                class="stretch collapse"
                hide-info
                .member=${member}
                .org=${org}
            ></pl-member-item>`;
            return html`<div
                class="member-row horizontally-padded ${index && rows[index - 1] !== "heading" ? "divided" : ""}"
            >
                ${selected.has(email)
                    ? html`<div class="joined-group padded horizontal layout center-aligning spacing">
                          ${details}
                          <pl-button
                              class="remove-group round slim"
                              .label=${$l("Remove {0} from group", email)}
                              @click=${() => (this._members = this._members.filter((m) => m.email !== email))}
                              ><pl-icon icon="close"></pl-icon
                          ></pl-button>
                      </div>`
                    : html`<div
                          class="menu-item"
                          role="button"
                          @click=${() => (this._members = [...this._members, { email, accountId }])}
                      >
                          ${details}
                      </div>`}
            </div>`;
        };
        return html`
            ${memberToolbar(
                this._members.length,
                this._searching,
                this._search,
                this._toggleSearch,
                (value) => (this._search = value),
                !!available.length,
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
                              itemSelector=".menu-item, .remove-group"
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
            await alert($l("Please enter a Group name!"), { title: $l("Group name required!") });
            this._nameInput.focus();
            return;
        }

        this._saveButton.start();

        try {
            this._saveButton.success();
            if (this.groupName === "new") {
                const group = await app.createGroup(
                    this._org!,
                    this._nameInput.value,
                    [...this._members],
                    [...this._vaults]
                );
                this._saveButton.success();
                this.go(`orgs/${this._org!.id}/groups/${encodeURIComponent(group.name)}`, undefined, true, true);
            } else {
                const group = await app.updateGroup(
                    this._org!,
                    { name: this.groupName },
                    {
                        name: this._nameInput.value,
                        members: [...this._members],
                        vaults: [...this._vaults],
                    }
                );
                this._saveButton.success();
                this.redirect(`orgs/${this._org!.id}/groups/${encodeURIComponent(group.name)}`);
            }

            this.requestUpdate();
        } catch (e) {
            this._saveButton.fail();
            alert(typeof e === "string" ? e : e.message || $l("Something went wrong. Please try again later!"), {
                type: "warning",
            });
            throw e;
        }
    }

    private async _removeGroup() {
        const confirmed = await confirm(
            $l("Are you sure you want to remove this group from this organization?"),
            $l("Remove"),
            $l("Cancel"),
            {
                type: "destructive",
                title: $l("Remove Group"),
                icon: "delete",
            }
        );

        if (confirmed) {
            this._saveButton.start();

            try {
                await app.updateOrg(this._org!.id, async (org) => {
                    org.groups = org.groups.filter((group) => group.name !== this._group!.name);
                });
                this.go(`orgs/${this.orgId}/groups`);

                this._saveButton.success();
            } catch (e) {
                this._saveButton.fail();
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
        this.go(`orgs/${this._org!.id}/groups/${group.name}`);
    }

    // private async _updateVaultPermissions(_vault: { id: string; readonly: boolean }, _e: Event) {
    //     // const select = e.target as Select<string>;
    // }

    static styles = [
        shared,
        orgTabStyles,
        accessStyles,
        css`
            pl-virtual-list {
                position: relative;
            }
            .member-row {
                height: 4.5rem;
                display: flex;
                flex-direction: column;
                justify-content: center;
            }
            .member-row.divided::before {
                content: "";
                position: absolute;
                inset: 0 var(--spacing) auto;
                border-top: var(--border-width) solid var(--border-color);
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

        const accountIsAdmin = org.isAdmin(app.account!);

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(`orgs/${this.orgId}/groups`)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="header-title stretch collapse horizontal center-aligning layout">
                        <pl-icon class="left-margined right-half-margined" icon="group"></pl-icon>
                        <pl-input
                            class="transparent skinny stretch collapse"
                            placeholder="Enter Group Name"
                            id="nameInput"
                            @input=${() => this.requestUpdate()}
                        >
                        </pl-input>
                    </div>

                    <pl-button class="transparent left-margined" ?hidden=${!accountIsAdmin || this.groupName === "new"}>
                        <pl-icon icon="more"></pl-icon>
                    </pl-button>

                    <pl-popover hide-on-click hide-on-leave>
                        <pl-list>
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
                        ? this._renderMembers()
                        : vaultAccess(org, this._vaults, [], (vaults) => (this._vaults = vaults)),
                    { scroll: this._tab !== "members" }
                )}

                <div
                    class="padded horizontal spacing evenly stretching layout"
                    ?hidden=${this.groupName !== "new" && !this.hasChanges}
                >
                    <pl-button
                        class="primary"
                        id="saveButton"
                        ?disabled=${!this._nameInput?.value || (!this._members.length && !this._vaults.length)}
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
