import { Group } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { PaneSplit } from "./pane-split";
import { shared } from "../styles";
import { app } from "../globals";
import "./group-item";
import "./icon";
import "./scroller";
import "./group-view";
import "./list";
import "./org-nav";
import { customElement, property } from "lit/decorators.js";
import { html, LitElement } from "lit";
import { checkFeatureDisabled } from "../lib/provisioning";

@customElement("pl-org-groups")
export class OrgGroupsView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/groups(?:\/([^\/]+))?/;

    @property()
    orgId: string = "";

    @property()
    groupName?: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    handleRoute([orgId, groupName]: [string, string]) {
        this.orgId = orgId;
        this.groupName = groupName && decodeURIComponent(groupName);

        if (
            this._org &&
            this.groupName === "new" &&
            checkFeatureDisabled(app.getOrgFeatures(this._org).addGroup, this._org.isOwner(app.account!))
        ) {
            this.redirect(`orgs/${orgId}/groups`);
        }
    }

    private async _createGroup() {
        this.go(`orgs/${this.orgId}/groups/new`);
    }

    private async _toggleGroup(group: Group) {
        if (this.groupName === group.name) {
            this.go(`orgs/${this.orgId}/groups/`);
        } else {
            this.go(`orgs/${this.orgId}/groups/${encodeURIComponent(group.name)}`);
        }
    }

    private _split = new PaneSplit(this, "orgListWidthPercent");

    static styles = [shared];

    render() {
        if (!this._org) {
            return;
        }

        const org = this._org!;
        const isAdmin = org.isAdmin(app.account!);
        const groups = org.groups.sort((a, b) => (a.name < b.name ? -1 : 1));

        return html`
            <div
                style="--list-width: ${this._split.width}%"
                class="fullbleed pane resizable layout ${this.groupName ? "open" : ""}"
            >
                <div class="vertical layout">
                    <header class="padded center-aligning horizontal layout">
                        <pl-org-nav></pl-org-nav>

                        <div class="stretch"></div>

                        <pl-button class="transparent" @click=${() => this._createGroup()} ?hidden=${!isAdmin}>
                            <pl-icon icon="add"></pl-icon>
                        </pl-button>
                    </header>

                    ${groups.length
                        ? html`
                              <pl-scroller class="stretch">
                                  <pl-list>
                                      ${groups.map(
                                          (group) => html`
                                              <div
                                                  class="menu-item horizontally-margined"
                                                  aria-selected=${group.name === this.groupName}
                                                  @click=${() => this._toggleGroup(group)}
                                              >
                                                  <pl-group-item class="stretch" .group=${group}></pl-group-item>
                                              </div>
                                          `
                                      )}
                                  </pl-list>
                              </pl-scroller>
                          `
                        : html`
                              <div class="stretch centering double-padded text-centering vertical layout">
                                  <pl-icon icon="group" class="enormous thin subtle" aria-hidden="true"></pl-icon>
                                  <div class="subtle double-margined">
                                      ${$l("This organization does not have any groups yet.")}
                                  </div>
                                  <pl-button class="slim ghost" @click=${() => this._createGroup()} ?hidden=${!isAdmin}>
                                      <pl-icon icon="add" class="right-margined"></pl-icon>
                                      <div>${$l("Create Group")}</div>
                                  </pl-button>
                              </div>
                          `}
                </div>

                ${this._split.gutter($l("Groups"))}
                <pl-group-view></pl-group-view>
            </div>
        `;
    }
}
