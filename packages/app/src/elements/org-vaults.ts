import { VaultID } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { app } from "../globals";
import { PaneSplit } from "./pane-split";
import { shared } from "../styles";
import "./vault-item";
import "./icon";
import "./vault-view";
import "./list";
import "./org-nav";
import { customElement, property } from "lit/decorators.js";
import { html, LitElement } from "lit";
import { checkFeatureDisabled } from "../lib/provisioning";

@customElement("pl-org-vaults")
export class OrgVaultsView extends Routing(StateMixin(LitElement)) {
    readonly routePattern = /^orgs\/([^\/]+)\/vaults(?:\/([^\/]+))?/;

    @property()
    orgId: string = "";

    @property()
    vaultId?: string;

    private get _org() {
        return app.getOrg(this.orgId);
    }

    handleRoute([orgId, vaultId]: [string, string]) {
        this.orgId = orgId;
        this.vaultId = vaultId;

        if (
            this._org &&
            this.vaultId === "new" &&
            checkFeatureDisabled(app.getOrgFeatures(this._org).addVault, this._org.isOwner(app.account!))
        ) {
            this.redirect(`orgs/${orgId}/vaults`);
        }
    }

    private async _toggleVault(vault: { id: VaultID }) {
        if (this.vaultId === vault.id) {
            this.go(`orgs/${this.orgId}/vaults/`);
        } else {
            this.go(`orgs/${this.orgId}/vaults/${vault.id}`);
        }
    }

    private async _createVault() {
        this.go(`orgs/${this.orgId}/vaults/new`);
    }

    private _split = new PaneSplit(this, "orgListWidthPercent");

    static styles = [shared];

    render() {
        if (!this._org) {
            return;
        }

        const org = this._org;
        const vaults = org.vaults;
        const isAdmin = org.isAdmin(app.account!);

        return html`
            <div
                style="--list-width: ${this._split.width}%"
                class="fullbleed pane resizable layout ${this.vaultId ? "open" : ""}"
            >
                <div class="vertical layout">
                    <header class="padded center-aligning horizontal layout">
                        <pl-org-nav></pl-org-nav>

                        <div class="stretch"></div>

                        <pl-button class="transparent" @click=${() => this._createVault()} ?hidden=${!isAdmin}>
                            <pl-icon icon="add"></pl-icon>
                        </pl-button>
                    </header>

                    ${vaults.length
                        ? html`
                              <pl-scroller class="stretch">
                                  <pl-list>
                                      ${vaults.map(
                                          (vault) => html`
                                              <div
                                                  class="menu-item horizontally-margined"
                                                  aria-selected=${vault.id === this.vaultId}
                                                  @click=${() => this._toggleVault(vault)}
                                              >
                                                  <pl-vault-item
                                                      class="stretch"
                                                      .vault=${vault}
                                                      .org=${org}
                                                  ></pl-vault-item>
                                              </div>
                                          `
                                      )}
                                  </pl-list>
                              </pl-scroller>
                          `
                        : html`
                              <div class="stretch centering double-padded text-centering vertical layout">
                                  <pl-icon icon="vault" class="enormous thin subtle" aria-hidden="true"></pl-icon>
                                  <div class="subtle double-margined">
                                      ${$l("This organization does not have any vaults yet.")}
                                  </div>
                                  <pl-button class="slim ghost" @click=${() => this._createVault()} ?hidden=${!isAdmin}>
                                      <pl-icon icon="add" class="right-margined"></pl-icon>
                                      <div>${$l("Create Vault")}</div>
                                  </pl-button>
                              </div>
                          `}
                </div>

                ${this._split.gutter($l("Vaults"))}
                <pl-vault-view></pl-vault-view>
            </div>
        `;
    }
}
