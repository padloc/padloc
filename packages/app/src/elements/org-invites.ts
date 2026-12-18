import { translate as $l } from "@padloc/locale/src/translate";
import { Invite } from "@padloc/core/src/invite";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { dialog, alert } from "../lib/dialog";
import { app } from "../globals";
import { PaneSplit } from "./pane-split";
import { shared } from "../styles";
import { Input } from "./input";
import { CreateInvitesDialog } from "./create-invites-dialog";
import "./invite-item";
import "./icon";
import "./invite-view";
import "./list";
import "./org-nav";
import { customElement, property, query, state } from "lit/decorators.js";
import { html, LitElement } from "lit";

@customElement("pl-org-invites")
export class OrgInvitesView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/invites(?:\/([^\/]+))?/;

    @property()
    orgId: string = "";

    @property()
    inviteId?: string;

    @query("#filterInput")
    private _filterInput: Input;

    @dialog("pl-create-invites-dialog")
    private _createInvitesDialog: CreateInvitesDialog;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    @state()
    private _filter: string = "";

    @state()
    private _filterActive: boolean = false;

    handleRoute([orgId, inviteId]: [string, string]) {
        this.orgId = orgId;
        this.inviteId = inviteId;
        if (!this._org?.isOwner(this.app.account!)) {
            this.redirect("");
        }
    }

    private async _createInvite() {
        const invites = await this._createInvitesDialog.show(this._org!);
        if (invites) {
            if (invites.length === 1) {
                this.go(`orgs/${this.orgId}/invites/${invites[0].id}`);
            } else {
                alert($l("Successfully created {0} invites!", invites.length.toString()));
            }
        }
    }

    private _updateFilter() {
        this._filter = this._filterInput.value;
    }

    private async _toggleInvite(invite: Invite) {
        if (this.inviteId === invite.id) {
            this.go(`orgs/${this.orgId}/invites/`);
        } else {
            this.go(`orgs/${this.orgId}/invites/${invite.id}`);
        }
    }

    private _clearFilter() {
        this._filter = this._filterInput.value = "";
        this._filterActive = false;
    }

    private async _showFilter() {
        this._filterActive = true;
        await this.updateComplete;
        this._filterInput.focus();
    }

    private _split = new PaneSplit(this, "orgListWidthPercent");

    static styles = [shared];

    render() {
        if (!this._org) {
            return;
        }

        const org = this._org!;
        const isOwner = org.isOwner(app.account!);
        const memFilter = this._filter.toLowerCase();
        const invites = memFilter
            ? org.invites.filter(({ email }) => email.toLowerCase().includes(memFilter))
            : org.invites;

        return html`
            <div
                style="--list-width: ${this._split.width}%"
                class="fullbleed pane resizable layout ${this.inviteId ? "open" : ""}"
            >
                <div class="vertical layout">
                    <header class="padded center-aligning horizontal layout" ?hidden=${this._filterActive}>
                        <pl-org-nav></pl-org-nav>

                        <div class="stretch"></div>

                        <pl-button class="transparent" @click=${() => this._showFilter()} ?hidden=${!isOwner}>
                            <pl-icon icon="search"></pl-icon>
                        </pl-button>

                        <pl-button class="transparent" @click=${() => this._createInvite()} ?hidden=${!isOwner}>
                            <pl-icon icon="add"></pl-icon>
                        </pl-button>
                    </header>

                    <header class="padded" ?hidden=${!this._filterActive}>
                        <pl-input
                            class="transparent slim dashed"
                            id="filterInput"
                            placeholder="${$l("Search...")}"
                            @input=${this._updateFilter}
                        >
                            <pl-icon icon="search" slot="before" class="left-margined"></pl-icon>
                            <pl-button class="transparent" slot="after" @click=${this._clearFilter}>
                                <pl-icon icon="cancel"></pl-icon>
                            </pl-button>
                        </pl-input>
                    </header>

                    <pl-scroller class="stretch" ?hidden=${!invites.length}>
                        <pl-list>
                            ${invites.map(
                                (invite) => html`
                                    <div
                                        class="menu-item horizontally-margined"
                                        aria-selected=${invite.id === this.inviteId}
                                        @click=${() => this._toggleInvite(invite)}
                                    >
                                        <pl-invite-item class="stretch" .invite=${invite}></pl-invite-item>
                                    </div>
                                `
                            )}
                        </pl-list>
                    </pl-scroller>

                    <div
                        class="stretch centering double-padded text-centering vertical layout"
                        ?hidden=${!!invites.length}
                    >
                        <pl-icon icon="mail" class="enormous thin subtle" aria-hidden="true"></pl-icon>
                        <div class="subtle double-margined">
                            ${org.invites.length
                                ? $l("No matching invites.")
                                : $l("This organization does not have any invites yet.")}
                        </div>
                        <pl-button
                            class="slim ghost"
                            @click=${() => this._createInvite()}
                            ?hidden=${!isOwner || !!org.invites.length}
                        >
                            <pl-icon icon="add" class="right-margined"></pl-icon>
                            <div>${$l("Invite New Members")}</div>
                        </pl-button>
                    </div>
                </div>

                ${this._split.gutter($l("Invites"))}
                <pl-invite-view></pl-invite-view>
            </div>
        `;
    }
}
