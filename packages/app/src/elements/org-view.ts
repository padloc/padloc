import "./drawer";
import "./search-input";
import { stringToBase64 } from "@padloc/core/src/encoding";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { alert, dialog } from "../lib/dialog";
import { checkFeatureDisabled } from "../lib/provisioning";
import { resolveGroupRoute } from "../lib/group-route";
import { Routing } from "../mixins/routing";
import { StateMixin } from "../mixins/state";
import { shared } from "../styles";
import { CreateInvitesDialog } from "./create-invites-dialog";
import { Input } from "./input";
import { PaneSplit } from "./pane-split";
import { pillGroup, orgTabStyles } from "./pill-group";
import "./member-item";
import "./member-view";
import "./vault-item";
import "./vault-view";
import { accessStyles, groupDetails } from "./org-access";
import "./group-view";
import { inviteCountStyles } from "./invite-actions";
import "./invite-item";
import "./invite-view";
import "./org-settings";
import { renderProvisioningContent } from "./provisioning-content";
import "./scroller";
import "./list";
import "./virtual-list";
import { repeat } from "lit/directives/repeat.js";

type Section = "members" | "vaults" | "groups" | "invites";

@customElement("pl-org-view")
export class OrgView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^/]+)(?:\/(\w+)(?:\/([^/]+))?)?/;
    private _lastTab = "members";
    private _split = new PaneSplit(this, "orgListWidthPercent");

    @state() private _orgId = "";
    @state() private _section: Section = "members";
    @state() private _selected?: string;
    @state() private _settings = false;
    @state() private _filter = "";
    @state() private _searching = false;

    @dialog("pl-create-invites-dialog")
    private _createInvitesDialog: CreateInvitesDialog;

    private get _base() {
        return `orgs/${this._orgId}`;
    }

    handleRoute([id, page, selected]: string[]) {
        const org = this.app.getOrg(id);
        const account = this.app.account;
        if (!account || !org?.isAdmin(account)) {
            this.redirect("");
            return;
        }
        const owner = org.isOwner(account);
        if (
            !["members", "groups", "vaults", "invites", "settings"].includes(page) ||
            (!owner && (page === "settings" || page === "invites"))
        ) {
            this.redirect(`orgs/${id}/members`);
            return;
        }
        if (page === "groups" && selected) {
            const groupId = resolveGroupRoute(org, selected);
            if (groupId !== selected) {
                this.redirect(`orgs/${id}/groups${groupId ? "/" + groupId : ""}`);
                return;
            }
        }
        if (selected === "new" && (page === "groups" || page === "vaults")) {
            const features = this.app.getOrgFeatures(org);
            if (checkFeatureDisabled(page === "groups" ? features.addGroup : features.addVault, owner)) {
                this.redirect(`orgs/${id}/${page}`);
                return;
            }
        }
        if (this._orgId !== id || page !== this._section) {
            this._filter = "";
            this._searching = false;
        }
        if (this._orgId !== id) this._section = this._lastTab = "members";
        this._orgId = id;
        this._settings = page === "settings";
        if (page === "members" || page === "groups" || page === "vaults" || page === "invites") this._section = page;
        if (this._section !== "invites") this._lastTab = this._section;
        this._selected = selected;
    }

    private async _add() {
        if (this._section === "groups" || this._section === "vaults") {
            this.go(`${this._base}/${this._section}/new`);
            return;
        }
        const invites = await this._createInvitesDialog.show(this.app.getOrg(this._orgId)!);
        if (invites?.length === 1) this.go(`${this._base}/invites/${invites[0].id}`);
        else if (invites?.length)
            alert($l("Successfully created {0} invites!", invites.length.toString()), {
                type: "success",
                title: $l("Invites Created"),
            });
    }

    private async _toggleSearch() {
        this._filter = "";
        this._searching = !this._searching;
        await this.updateComplete;
        if (this._searching) this.shadowRoot?.querySelector<Input>("#filter")?.focus();
    }

    private _row(id: string, content: TemplateResult) {
        const selected = !this._settings && this._selected === id;
        return html`<div
            class="menu-item horizontally-margined"
            aria-selected=${selected}
            @click=${() => this.go(`${this._base}/${this._section}${selected ? "" : "/" + id}`)}
        >
            ${content}
        </div>`;
    }

    private _detail() {
        if (this._settings)
            return html`<pl-org-settings .backPath=${`${this._base}/${this._section}`}></pl-org-settings>`;
        switch (this._section) {
            case "members":
                return html`<pl-member-view></pl-member-view>`;
            case "groups":
                return html`<pl-group-view></pl-group-view>`;
            case "vaults":
                return html`<pl-vault-view></pl-vault-view>`;
            case "invites":
                return html`<pl-invite-view></pl-invite-view>`;
        }
    }

    static styles = [
        shared,
        orgTabStyles,
        inviteCountStyles,
        accessStyles,
        css`
            .empty-state {
                box-sizing: border-box;
                min-height: 100%;
                padding: calc(3 * var(--spacing));
            }

            pl-org-settings {
                position: relative;
            }
        `,
    ];

    render() {
        const org = this.app.getOrg(this._orgId);
        const account = this.app.account;
        if (!org || !account || !org.isAdmin(account)) return;
        const owner = org.isOwner(account);
        const { quota, status, statusMessage } = this.app.getOrgProvisioning(org);
        const frozen = status === ProvisioningStatus.Frozen;
        const section = this._section;
        const invites = section === "invites";
        const toConfirm = this.app.getInvitesToConfirm(org).length;
        const inviteLabel = toConfirm ? `${$l("Invites awaiting your confirmation")} (${toConfirm})` : $l("Invites");
        const tabs = [
            { id: "members", icon: "members", name: $l("Members") },
            { id: "vaults", icon: "vaults", name: $l("Vaults") },
            { id: "groups", icon: "group", name: $l("Groups") },
        ].filter((tab) => tab.id !== "groups" || org.groups.length || !this.app.getOrgFeatures(org).addGroup.hidden);
        const title = tabs.find((tab) => tab.id === section)?.name || (invites ? $l("Invites") : $l("Groups"));
        const count = org[section].length;
        const limit = section === "invites" ? -1 : quota[section];
        const canAdd = owner || section === "groups" || section === "vaults";
        const addLabel =
            section === "groups"
                ? $l("Create Group")
                : section === "vaults"
                ? $l("Create Vault")
                : $l("Invite New Members");
        const filter = this._filter.trim().toLowerCase();
        const matches = (value: string) => value.toLowerCase().includes(filter);
        const members = section === "members" ? org.members.filter((m) => matches(m.email) || matches(m.name)) : [];
        let rows: TemplateResult[] = [];
        switch (section) {
            case "vaults":
                rows = org.vaults
                    .filter((v) => matches(v.name))
                    .map((v) =>
                        this._row(
                            v.id,
                            html`<pl-vault-item
                                class="stretch"
                                .vault=${v}
                                .org=${org}
                                .itemCount=${this.app.getVault(v.id)?.items.size}
                            ></pl-vault-item>`
                        )
                    );
                break;
            case "groups": {
                const vaultNames = new Map(org.vaults.map((v) => [v.id, v.name]));
                rows = org.groups
                    .filter((g) => matches(g.name))
                    .map((g) => this._row(g.id, groupDetails(g, vaultNames, { showMemberCount: true })));
                break;
            }
            case "invites":
                rows = org.invites
                    .filter((i) => matches(i.email))
                    .map((i) => this._row(i.id, html`<pl-invite-item class="stretch" .invite=${i}></pl-invite-item>`));
                break;
        }
        return html` <div
            class="fullbleed pane resizable layout ${this._selected || this._settings ? "open" : ""}"
            style="--list-width: ${this._split.width}%"
        >
            <div class="vertical layout">
                <header class="padded">
                    <div class="horizontal layout center-aligning">
                        <pl-button
                            class="transparent skinny stretch menu-button header-title"
                            @click=${() =>
                                this.dispatchEvent(new CustomEvent("toggle-menu", { composed: true, bubbles: true }))}
                        >
                            <div
                                class="half-margined fill-horizontally horizontal spacing center-aligning layout text-left-aligning"
                            >
                                <pl-icon icon="org"></pl-icon>
                                <div class="stretch ellipsis">${org.name}</div>
                            </div></pl-button
                        >
                        ${frozen
                            ? html`<pl-button
                                  class="negative slim"
                                  title=${$l("This Space is frozen")}
                                  @click=${async () => {
                                      const showBilling = owner && !!this.app.getAccountProvisioning().billingPage;
                                      const choice = await alert(renderProvisioningContent(statusMessage), {
                                          title: $l("This Space is frozen"),
                                          icon: "frozen",
                                          options: showBilling
                                              ? [$l("Review Billing"), $l("Dismiss")]
                                              : [$l("Dismiss")],
                                      });
                                      if (showBilling && choice === 0) this.go("settings/billing");
                                  }}
                              >
                                  <pl-icon icon="frozen"></pl-icon>
                                  <span class="small semibold left-half-margined">${$l("Frozen")}</span>
                              </pl-button>`
                            : owner
                            ? html`<pl-button
                                  class="transparent"
                                  title=${inviteLabel}
                                  .label=${inviteLabel}
                                  ?toggled=${invites && !this._settings}
                                  @click=${() =>
                                      this.go(
                                          `${this._base}/${invites && !this._settings ? this._lastTab : "invites"}`
                                      )}
                              >
                                  <pl-icon icon="mail"></pl-icon>${toConfirm
                                      ? html`<span class="invite-count tiny bold left-half-margined"
                                            >${toConfirm}</span
                                        >`
                                      : nothing}</pl-button
                              >`
                            : nothing}
                        ${owner
                            ? html`
                                  <pl-button
                                      class="transparent"
                                      title=${$l("Settings")}
                                      aria-label=${$l("Settings")}
                                      ?toggled=${this._settings}
                                      @click=${() => this.go(`${this._base}/${this._settings ? section : "settings"}`)}
                                      ><pl-icon icon="settings"></pl-icon
                                  ></pl-button>
                              `
                            : nothing}
                    </div>
                    ${invites && !frozen
                        ? nothing
                        : pillGroup({
                              label: $l("Space"),
                              options: tabs,
                              selected: section,
                              onSelect: (id) => this.go(`${this._base}/${id}`),
                              panel: "list",
                              className: "top-margined small",
                          })}
                </header>
                <div
                    id="list"
                    class="vertical layout stretch collapse"
                    role=${invites ? "region" : "tabpanel"}
                    aria-label=${title}
                >
                    <div class="horizontal layout center-aligning horizontally-padded">
                        <div class="stretch small left-margined horizontal spacing center-aligning layout">
                            <strong class="${limit !== -1 && count > limit ? "negative" : ""}"
                                >${count}${limit !== -1 ? ` / ${limit}` : ""}</strong
                            >
                            <span class="uppercase semibold">${title}</span>
                        </div>
                        <pl-button
                            class="transparent"
                            ?toggled=${this._searching}
                            title=${this._searching ? $l("Cancel") : $l("Search...")}
                            @click=${this._toggleSearch}
                            ><pl-icon icon="search"></pl-icon
                        ></pl-button>
                        ${canAdd
                            ? html`<pl-button
                                  class="transparent"
                                  title=${addLabel}
                                  aria-label=${addLabel}
                                  @click=${this._add}
                                  ><pl-icon icon="add"></pl-icon
                              ></pl-button>`
                            : nothing}
                    </div>

                    <pl-drawer ?collapsed=${!this._searching} ?inert=${!this._searching}>
                        <div class="padded">
                            <pl-search-input
                                id="filter"
                                cancellable
                                placeholder=${$l("Search...")}
                                .value=${this._filter}
                                @input=${(e: Event) => (this._filter = (e.currentTarget as Input).value)}
                                @cancel=${this._toggleSearch}
                            ></pl-search-input>
                        </div>
                    </pl-drawer>
                    ${members.length
                        ? repeat(
                              [filter],
                              (value) => value,
                              () =>
                                  html` <pl-virtual-list
                                      class="stretch collapse"
                                      itemSelector=".menu-item"
                                      .data=${members}
                                      .renderItem=${(m: (typeof members)[number], index: number) =>
                                          html`<div class="member-row ${index ? "divided" : ""}">
                                              ${this._row(
                                                  stringToBase64(m.email),
                                                  html`<pl-member-item
                                                      compact
                                                      class="stretch"
                                                      .member=${m}
                                                      .org=${org}
                                                  ></pl-member-item>`
                                              )}
                                          </div>`}
                                  ></pl-virtual-list>`
                          )
                        : html`<pl-scroller class="stretch">
                              ${rows.length
                                  ? html`<pl-list class="divided-list">${rows}</pl-list>`
                                  : html`<div
                                        class="vertical layout center-aligning text-centering ${filter
                                            ? "double-padded"
                                            : "empty-state center-justifying double-spacing"}"
                                    >
                                        <div class="subtle">
                                            ${filter
                                                ? $l("Nothing Found")
                                                : invites
                                                ? $l("This Space does not have any invites yet.")
                                                : section === "groups"
                                                ? $l("This Space does not have any groups yet.")
                                                : $l("This Space does not have any vaults yet.")}
                                        </div>
                                        ${canAdd && !filter
                                            ? html`<pl-button @click=${this._add}>
                                                  <pl-icon
                                                      class="right-margined"
                                                      icon=${invites
                                                          ? "invite"
                                                          : section === "groups"
                                                          ? "group"
                                                          : "vault"}
                                                  ></pl-icon>
                                                  ${addLabel}
                                              </pl-button>`
                                            : nothing}
                                    </div>`}
                          </pl-scroller>`}
                </div>
            </div>
            ${this._split.gutter(title)} ${this._detail()}
        </div>`;
    }
}
