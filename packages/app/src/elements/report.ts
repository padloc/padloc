import { vaultItemRow, vaultItemRowStyles } from "./items-list";
import { pillGroup, orgTabStyles } from "./pill-group";
import { translate as $l } from "@padloc/locale/src/translate";
import { AuditType } from "@padloc/core/src/item";
import { customElement, state } from "lit/decorators.js";
import { css, html, nothing } from "lit";
import { app } from "../globals";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { View } from "./view";
import { descriptionForAudit, iconForAudit, titleTextForAudit } from "../lib/audit";
import { Vault } from "@padloc/core/src/vault";
import "./popover";
import { PaneSplit } from "./pane-split";
import { repeat } from "lit/directives/repeat.js";
import { Org } from "@padloc/core/src/org";
import "./rich-content";

@customElement("pl-report")
export class Audit extends StateMixin(Routing(View)) {
    readonly routePattern = /^report(?:\/(\w+))?$/;
    private _split = new PaneSplit(this, "reportListWidthPercent");
    @state() private _category?: string;

    private _defaultCategory?: AuditType;

    updated(changes: Map<string, any>) {
        super.updated(changes);
        if (
            this.active &&
            this.router.path === "report" &&
            this._defaultCategory &&
            window.matchMedia("(min-width: 801px)").matches
        ) {
            this.redirect("report/" + this._defaultCategory);
        }
    }

    handleRoute([category]: string[]) {
        this._category = category;
    }

    @state()
    private _selectedId: string | null = null;

    private get _selected() {
        if (!this._selectedId) {
            return null;
        }
        if (this._selectedId === app.mainVault?.id) {
            return app.mainVault;
        }
        const org = app.getOrg(this._selectedId);
        return org && !app.getOrgFeatures(org).securityReport.hidden ? org : null;
    }

    shouldUpdate() {
        return !!app.account;
    }

    static styles = [
        ...View.styles,
        ...orgTabStyles,
        vaultItemRowStyles,
        css`
            .results .list-item:not(:first-child) {
                border-top-width: 0;
            }
            .results {
                background: var(--color-background);
            }
        `,
    ];

    render() {
        const allItems = app.auditedItems;
        const mainVault = app.mainVault;
        const scope = this._selected;
        const selectedId = scope?.id ?? null;
        const items =
            scope instanceof Vault
                ? allItems.filter(({ vault }) => vault.id === scope.id)
                : scope instanceof Org
                ? allItems.filter(({ vault }) => vault.org?.id === scope.id)
                : allItems;
        const settings = app.account!.settings.securityReport;
        const enabled = {
            [AuditType.WeakPassword]: settings.weakPasswords,
            [AuditType.ReusedPassword]: settings.reusedPasswords,
            [AuditType.CompromisedPassword]: settings.compromisedPaswords,
            [AuditType.ExpiredItem]: settings.expiredItems,
        };
        const notice = this._notice();
        const categories = notice
            ? []
            : Object.values(AuditType)
                  .filter((type) => enabled[type])
                  .map((type) => ({
                      type,
                      matches: items.filter(({ item }) => item.auditResults.some((result) => result.type === type)),
                  }));
        const chosen = categories.find(({ type }) => type === this._category);
        // Weak passwords comes first unless the user disabled that check.
        this._defaultCategory = categories[0]?.type;
        const current = chosen ?? categories[0];
        const tabs: { id: string | null; name: string; icon: string }[] = [
            { id: null, name: $l("All"), icon: "vaults" },
        ];
        if (mainVault) {
            tabs.push({ id: mainVault.id, name: $l("My Vault"), icon: "vault" });
        }
        for (const org of app.orgs) {
            if (!app.getOrgFeatures(org).securityReport.hidden) {
                tabs.push({ id: org.id, name: org.name, icon: "org" });
            }
        }

        return html` <div
            class="fullbleed pane resizable layout ${chosen ? "open" : ""}"
            style="--list-width: ${this._split.width}%"
        >
            <div class="vertical layout">
                <header class="padded">
                    <div class="spacing center-aligning horizontal layout">
                        <pl-button
                            class="transparent skinny menu-button header-title"
                            @click=${() =>
                                this.dispatchEvent(new CustomEvent("toggle-menu", { composed: true, bubbles: true }))}
                        >
                            <div class="half-margined horizontal spacing center-aligning layout text-left-aligning">
                                <pl-icon icon="audit-pass"></pl-icon>
                                <div class="stretch ellipsis">${$l("Security Report")}</div>
                            </div>
                        </pl-button>

                        <div class="stretch"></div>

                        <pl-button class="transparent" @click=${() => this.router.go("settings/security")}
                            ><pl-icon icon="settings"></pl-icon
                        ></pl-button>
                    </div>
                    ${app.orgs.length
                        ? pillGroup({
                              label: $l("Vault"),
                              options: tabs,
                              selected: selectedId,
                              onSelect: (id) => (this._selectedId = id),
                              panel: "categories",
                              className: "top-margined small",
                          })
                        : ""}
                </header>
                <pl-scroller
                    id="categories"
                    role=${app.orgs.length ? "tabpanel" : "region"}
                    aria-label=${$l("Security Report")}
                    class="stretch"
                >
                    ${notice ??
                    html`<pl-list>
                        ${categories.map(
                            ({ type, matches }) => html` <div
                                class="menu-item horizontally-margined"
                                aria-selected=${type === chosen?.type}
                                @click=${() => this.go("report/" + type)}
                            >
                                <pl-icon icon=${iconForAudit(type)}></pl-icon>
                                <div class="stretch">${titleTextForAudit(type)}</div>
                                <span class="small bold ${matches.length ? "negative highlight" : "highlight"}"
                                    >${matches.length}</span
                                >
                            </div>`
                        )}
                    </pl-list>`}
                </pl-scroller>
            </div>
            ${this._split.gutter($l("Security Report"))}
            <div class="results vertical layout">
                ${current
                    ? html`
                          <header class="padded horizontal center-aligning layout">
                              <pl-button class="transparent back-button" @click=${() => this.go("report")}
                                  ><pl-icon icon="backward"></pl-icon
                              ></pl-button>
                              <div
                                  class="padded header-title horizontal center-aligning layout spacing stretch collapse"
                              >
                                  <pl-icon icon=${iconForAudit(current.type)}></pl-icon>
                                  <div class="stretch ellipsis">${titleTextForAudit(current.type)}</div>
                              </div>
                              <pl-button class="transparent" aria-label=${$l("Info")}
                                  ><pl-icon icon="info-round"></pl-icon
                              ></pl-button>
                              <pl-popover class="small double-padded max-width-20em"
                                  >${descriptionForAudit(current.type)}</pl-popover
                              >
                          </header>
                          ${repeat(
                              [selectedId + "/" + current.type],
                              (key) => key,
                              () =>
                                  html`<pl-scroller class="stretch">
                                      ${current.matches.length
                                          ? html`<pl-list role="listbox" aria-label=${titleTextForAudit(current.type)}>
                                                ${current.matches.map((entry) =>
                                                    vaultItemRow(
                                                        entry,
                                                        () =>
                                                            this.go("items/" + entry.item.id, { report: current.type }),
                                                        {
                                                            auditType: current.type,
                                                        }
                                                    )
                                                )}
                                            </pl-list>`
                                          : html`<div class="fullbleed centering subtle vertical layout">
                                                <pl-icon icon="audit-pass" class="enormous thin"></pl-icon>
                                                <div class="padded">${$l("Nothing Found")}</div>
                                            </div>`}
                                  </pl-scroller>`
                          )}
                      `
                    : nothing}
            </div>
        </div>`;
    }

    private _notice() {
        if (!app.orgs.length || this._selected === app.mainVault) {
            const feature = app.getAccountFeatures().securityReport;
            if (feature.disabled && feature.message) {
                return html`
                    <pl-rich-content
                        .type=${feature.message?.type}
                        .content=${feature.message?.content}
                        style="display: block; overflow: hidden; padding: 1em;"
                    ></pl-rich-content>
                `;
            }
        } else if (this._selected instanceof Org) {
            const feature = app.getOrgFeatures(this._selected).securityReport;
            const message = this._selected.isOwner(app.account!)
                ? feature.messageOwner || feature.message
                : feature.message;
            if (feature.disabled && message) {
                return html`
                    <pl-rich-content
                        .type=${message?.type}
                        .content=${message?.content}
                        style="display: block; overflow: hidden; padding: 1em;"
                    ></pl-rich-content>
                `;
            }
        }

        if (
            !app.account?.settings.securityReport.weakPasswords &&
            !app.account?.settings.securityReport.reusedPasswords &&
            !app.account?.settings.securityReport.compromisedPaswords &&
            !app.account?.settings.securityReport.expiredItems
        ) {
            return html`
                <div class="fullbleed centering double-padded text-centering vertical layout">
                    <pl-icon icon="audit-fail" class="enormous thin subtle"></pl-icon>

                    <div class="subtle padded">${$l("All Security Reports have been disabled.")}</div>

                    <pl-button class="small top-margined ghost" @click=${() => this.router.go("settings/security")}>
                        <pl-icon class="right-margined" icon="settings"></pl-icon>
                        ${$l("Enable In Settings")}
                        <pl-icon class="left-margined" icon="arrow-right"></pl-icon>
                    </pl-button>
                </div>
            `;
        }
    }
}
