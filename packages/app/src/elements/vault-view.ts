import { OrgMember } from "@padloc/core/src/org";
import { Vault } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import { shared } from "../styles";
import { app } from "../globals";
import { alert, prompt } from "../lib/dialog";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { Button } from "./button";
import "./icon";
import "./member-item";
import "./scroller";
import { VirtualList } from "./virtual-list";
import { repeat } from "lit/directives/repeat.js";
import "./popover";
import "./list";
import { Input } from "./input";
import { orgTabStyles } from "./pill-group";
import {
    accessStyles,
    accessTabs,
    accessList,
    directoryMarker,
    sortedAccessRows,
    renderAccessRow,
    memberHeading,
    memberToolbar,
    AccessRow,
} from "./org-access";
import { customElement, property, query, state } from "lit/decorators.js";
import { css, html, LitElement } from "lit";

@customElement("pl-vault-view")
export class VaultView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/vaults(?:\/([^\/]+))?/;

    @property()
    vaultId: string;

    @property()
    orgId: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    private get _vault() {
        if (this.vaultId === "new") {
            return new Vault();
        }
        return this._org && this._org.vaults.find((v) => v.id === this.vaultId);
    }

    @query("#saveButton")
    private _saveButton: Button;

    @query("#nameInput")
    private _nameInput: Input;

    @state()
    private _groups: { name: string; readonly: boolean }[] = [];

    @state()
    private _members: { email: string; name: string; readonly: boolean }[] = [];

    @state() private _tab: "groups" | "members" = "groups";

    @state() private _search = "";

    @state() private _searching = false;

    private async _toggleSearch() {
        this._searching = !this._searching;
        this._search = "";
        await this.updateComplete;
        if (this._searching) this.shadowRoot?.querySelector<Input>("#memberSearch")?.focus();
    }

    async handleRoute([orgId, vaultId]: [string, string]) {
        if (this.orgId !== orgId || this.vaultId !== vaultId) {
            this._search = "";
            this._searching = false;
        }
        this.orgId = orgId;
        this.vaultId = vaultId;
        await this.updateComplete;
        this.clearChanges();
        if (vaultId === "new") {
            this._nameInput.focus();
            this._addMember(this._org?.getMember(app.account!)!);
        }
    }

    private _getCurrentGroups() {
        if (!this._org) {
            return [];
        }

        const groups: { name: string; readonly: boolean }[] = [];

        for (const group of this._org.groups) {
            const vault = group.vaults.find((v) => v.id === this.vaultId);
            if (vault) {
                groups.push({ name: group.name, readonly: vault.readonly });
            }
        }

        return groups;
    }

    private _getCurrentMembers() {
        if (!this._org) {
            return [];
        }

        const members: { email: string; name: string; readonly: boolean }[] = [];

        for (const member of this._org.members) {
            const vault = member.vaults.find((v) => v.id === this.vaultId);
            if (vault) {
                members.push({ email: member.email, name: member.name, readonly: vault.readonly });
            }
        }

        return members;
    }

    get hasChanges() {
        if (!this._org || !this._vault || !this._nameInput) {
            return false;
        }

        const hasNameChanged = this._nameInput.value !== this._vault!.name;

        const currentGroups = this._getCurrentGroups();
        const hasGroupsChanged =
            this._groups.length !== currentGroups.length ||
            this._groups.some((group) => {
                const other = currentGroups.find((g) => g.name === group.name);
                return !other || other.readonly !== group.readonly;
            });

        const currentMembers = this._getCurrentMembers();
        const hasMembersChanged =
            this._members.length !== currentMembers.length ||
            this._members.some((member) => {
                const other = currentMembers.find((m) => m.email === member.email);
                return !other || other.readonly !== member.readonly;
            });

        return hasNameChanged || hasGroupsChanged || hasMembersChanged;
    }

    async clearChanges(): Promise<void> {
        this._members = this._getCurrentMembers();
        this._groups = this._getCurrentGroups();
        this._nameInput && (this._nameInput.value = (this._vault && this._vault.name) || "");
    }

    private _cancel() {
        this.clearChanges();
        if (this.vaultId === "new") {
            this.go(`orgs/${this.orgId}/vaults`);
        }
    }

    private _addMember({ email, name }: OrgMember) {
        this._members.push({ email, name, readonly: false });
        this.requestUpdate();
    }

    private _renderGroups() {
        const org = this._org!;
        if (!org.groups.length)
            return html`<div class="double-padded subtle text-centering">
                ${$l("This Space does not have any groups yet.")}
            </div>`;
        return accessList(
            org.groups.map(({ name, directoryManaged }) => ({
                key: name,
                label: $l("Access for {0}", name),
                details: html`<pl-icon class="header-title" icon="group"></pl-icon>
                    <div class="stretch collapse semibold ellipsis">${name} ${directoryMarker(directoryManaged)}</div>`,
                direct: this._groups.find((g) => g.name === name),
                change: (grant) => {
                    const others = this._groups.filter((g) => g.name !== name);
                    this._groups = grant ? [...others, { name, ...grant }] : others;
                },
            }))
        );
    }

    @state()
    private _headingVisible = false;

    private _memberHeading = memberHeading((visible) => (this._headingVisible = visible));

    private _renderMembers() {
        const org = this._org!;
        const vaultName = this._nameInput?.value || this._vault?.name || $l("New Vault");
        const members = new Map(this._members.map((m) => [m.email, m]));
        const grants = new Map(this._groups.map((g) => [g.name, g]));
        const query = this._search.trim().toLowerCase();
        const assigned: AccessRow[] = [];
        const available: AccessRow[] = [];
        let count = 0;
        for (const member of org.members) {
            const direct = members.get(member.email);
            const groups = org.getGroupsForMember(member).flatMap((g) => grants.get(g.name) ?? []);
            const hasAccess = !!direct || groups.length > 0;
            if (hasAccess) count++;
            if (query && !member.email.toLowerCase().includes(query) && !member.name.toLowerCase().includes(query))
                continue;
            const { email, name } = member;
            (hasAccess ? assigned : available).push({
                key: email,
                label: $l("Access for {0}", email),
                details: html`<pl-member-item
                    class="stretch collapse"
                    compact
                    .groupAccess=${grants}
                    .editedVault=${{ id: this.vaultId, name: vaultName, direct }}
                    .member=${member}
                    .org=${org}
                ></pl-member-item>`,
                direct,
                groups,
                change: (grant) => {
                    const others = this._members.filter((m) => m.email !== email);
                    this._members = grant ? [...others, { email, name, ...grant }] : others;
                },
            });
        }
        const rows = sortedAccessRows(assigned);
        const data = available.length ? [...rows, "heading" as const, ...sortedAccessRows(available)] : rows;
        type Row = (typeof data)[number];
        const renderRow = (row: Row, index: number) => html` <div
            class="member-row horizontally-padded ${row !== "heading" && index && data[index - 1] !== "heading"
                ? "divided"
                : ""}"
        >
            ${row === "heading" ? this._memberHeading() : renderAccessRow(row, { showInherited: false })}
        </div>`;
        return html`
            ${memberToolbar(
                count,
                this._searching,
                this._search,
                this._toggleSearch,
                (value) => (this._search = value),
                !!available.length,
                this._headingVisible,
                () => this.shadowRoot?.querySelector<VirtualList<Row>>("pl-virtual-list")?.scrollToIndex(rows.length)
            )}
            ${data.length
                ? repeat(
                      [JSON.stringify([this.vaultId, query])],
                      (key) => key,
                      () => html` <pl-virtual-list
                          class="stretch collapse"
                          itemSelector="pl-select"
                          .data=${data}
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
            await alert($l("Please enter a Vault name!"), { type: "warning", title: $l("Vault name required!") });
            this._nameInput.focus();
            return;
        }

        if (this._nameInput.value.toLowerCase() === "new") {
            await alert($l("Please enter a different Vault name!"), { type: "warning", title: $l("Reserved Name!") });
            this._nameInput.focus();
            return;
        }

        if (!this._groups.length && !this._members.length) {
            await alert($l("Please assign at least one member or group to this vault!"), {
                type: "warning",
                title: $l("Vault Access Required"),
            });
            return;
        }

        this._saveButton.start();

        try {
            if (this.vaultId === "new") {
                const vault = await app.createVault(
                    this._nameInput.value,
                    this._org!,
                    [...this._members],
                    [...this._groups]
                );
                this.go(`orgs/${this._org!.id}/vaults/${vault.id}`, undefined, true, true);
            } else {
                await app.updateVaultAccess(
                    this.orgId,
                    this.vaultId,
                    this._nameInput.value,
                    [...this._members],
                    [...this._groups]
                );
            }

            this._saveButton.success();
            this.requestUpdate();
        } catch (e) {
            this._saveButton.fail();
            alert(typeof e === "string" ? e : e.message || $l("Something went wrong. Please try again later!"), {
                title: $l("Couldn’t Save Vault"),
                type: "warning",
            });
            throw e;
        }
    }

    private async _removeVault() {
        const deleted = await prompt(
            $l(
                "Are you sure you want to delete this vault? " +
                    "All the data stored in it will be lost! " +
                    "This action can not be undone."
            ),
            {
                type: "destructive",
                title: $l("Delete Vault"),
                confirmLabel: $l("Delete"),
                placeholder: $l("Type 'DELETE' to confirm"),
                validate: async (val) => {
                    if (val !== "DELETE") {
                        throw $l("Type 'DELETE' to confirm");
                    }

                    await app.deleteVault(this.vaultId);

                    return val;
                },
            }
        );

        if (deleted) {
            alert($l("Vault deleted successfully!"), { title: $l("Delete Vault"), type: "success" });
            this.go(`orgs/${this.orgId}/vaults`);
        }
    }

    static styles = [
        shared,
        orgTabStyles,
        accessStyles,
        css`
            :host {
                position: relative;
                background: var(--color-background);
            }
        `,
    ];

    render() {
        const org = this._org;
        const vault = this._vault;

        if (!org || !vault) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout subtle">
                    <pl-icon icon="vault" class="enormous thin"></pl-icon>

                    <div>${$l("No vault selected.")}</div>
                </div>
            `;
        }

        const accountIsAdmin = org.isAdmin(app.account!);

        return html`
            <div class="fullbleed vertical layout">
                <header class="padded horizontal center-aligning layout">
                    <pl-button class="transparent back-button" @click=${() => this.go(`orgs/${this.orgId}/vaults`)}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>

                    <div class="header-title stretch collapse horizontal center-aligning layout">
                        <pl-icon class="left-margined right-half-margined" icon="vault"></pl-icon>
                        <pl-input
                            class="transparent skinny stretch collapse"
                            .placeholder=${$l("Enter Vault Name")}
                            id="nameInput"
                            @change=${() => this.requestUpdate()}
                            >${vault.name}</pl-input
                        >
                    </div>

                    <pl-button class="transparent left-margined" ?hidden=${!accountIsAdmin || this.vaultId === "new"}>
                        <pl-icon icon="more"></pl-icon>
                    </pl-button>

                    <pl-popover hide-on-click hide-on-leave>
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
                            @click=${this._removeVault}
                        >
                            <pl-icon icon="delete"></pl-icon>
                            <div class="ellipsis">${$l("Delete")}</div>
                        </div>
                    </pl-popover>
                </header>

                ${accessTabs<"groups" | "members">(
                    $l("Vault access"),
                    ["groups", "members"],
                    this._tab,
                    (tab) => {
                        if (this._tab !== tab) {
                            this._tab = tab;
                            this.shadowRoot!.getElementById("access")!.scrollTop = 0;
                        }
                    },
                    this._tab === "groups" ? this._renderGroups() : this._renderMembers(),
                    { scroll: this._tab !== "members" }
                )}

                <div
                    class="padded horizontal spacing evenly stretching layout"
                    ?hidden=${this.vaultId !== "new" && !this.hasChanges}
                >
                    <pl-button
                        class="primary"
                        id="saveButton"
                        @click=${this._save}
                        ?disabled=${!this._nameInput?.value || (!this._members.length && !this._groups.length)}
                    >
                        ${$l("Save")}
                    </pl-button>

                    <pl-button @click=${this._cancel}> ${$l("Cancel")} </pl-button>
                </div>
            </div>
        `;
    }
}
