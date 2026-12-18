import { translate as $l } from "@padloc/locale/src/translate";
import { AuditType, VaultItem } from "@padloc/core/src/item";
import { customElement, state } from "lit/decorators.js";
import { css, html } from "lit";
import { app } from "../globals";
import { StateMixin } from "../mixins/state";
import { Routing } from "../mixins/routing";
import { View } from "./view";
import { descriptionForAudit, iconForAudit, titleTextForAudit } from "../lib/audit";
import { Vault } from "@padloc/core/src/vault";
import "./popover";
import { Org } from "@padloc/core/src/org";
import "./rich-content";

@customElement("pl-report")
export class Audit extends StateMixin(Routing(View)) {
    readonly routePattern = /^report/;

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

    private get _items() {
        const filterBy = this._selected;

        if (filterBy instanceof Vault) {
            return app.auditedItems.filter((item) => item.vault.id === filterBy.id);
        } else if (filterBy instanceof Org) {
            return app.auditedItems.filter((item) => item.vault.org?.id === filterBy.id);
        } else {
            return app.auditedItems;
        }
    }

    shouldUpdate() {
        return !!app.account;
    }

    static styles = [
        ...View.styles,
        css`
            [role="tablist"] {
                overflow-x: auto;
                gap: calc(0.5 * var(--spacing));
            }

            .menu-item[role="tab"] {
                flex: none;
                white-space: nowrap;
                max-width: 100%;
                margin: 0;
                padding: var(--spacing);
            }

            .menu-item:focus-visible {
                outline: 1px solid var(--color-highlight);
                outline-offset: -1px;
            }

            .counts {
                display: grid;
                grid-gap: 1em;
                margin: 0 0.5em;
                grid-template-columns: repeat(auto-fit, minmax(20em, 1fr));
            }

            @media (max-width: 800px) {
                .counts {
                    grid-template-columns: repeat(auto-fit, minmax(15em, 1fr));
                }
            }
        `,
    ];

    private _onTabKeydown(event: KeyboardEvent) {
        const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll("button"));
        const index = tabs.indexOf(event.target as HTMLButtonElement);
        const next = new Map([
            ["ArrowLeft", (index + tabs.length - 1) % tabs.length],
            ["ArrowRight", (index + 1) % tabs.length],
            ["Home", 0],
            ["End", tabs.length - 1],
        ]).get(event.key);
        if (next !== undefined) {
            event.preventDefault();
            tabs[next].focus();
            tabs[next].click();
        }
    }

    render() {
        const allItems = app.auditedItems;
        const mainVault = app.mainVault;
        const selectedId = this._selected?.id ?? null;
        const tabs: { id: string | null; name: string; icon: string; count: number }[] = [
            { id: null, name: $l("All Vaults"), icon: "vaults", count: allItems.length },
        ];
        if (mainVault) {
            const count = allItems.filter(({ vault }) => vault.id === mainVault.id).length;
            tabs.push({ id: mainVault.id, name: $l("My Vault"), icon: "vault", count });
        }
        for (const org of app.orgs) {
            if (!app.getOrgFeatures(org).securityReport.hidden) {
                const count = allItems.filter(({ vault }) => vault.org?.id === org.id).length;
                tabs.push({ id: org.id, name: org.name, icon: "org", count });
            }
        }

        return html`
            <div class="fullbleed vertical layout">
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
                    <div
                        class="top-margined horizontal layout hide-scrollbar"
                        role="tablist"
                        aria-label=${$l("Vault")}
                        ?hidden=${!app.orgs.length}
                        @keydown=${this._onTabKeydown}
                    >
                        ${tabs.map(
                            ({ id, name, icon, count }) => html`
                                <button
                                    class="menu-item"
                                    role="tab"
                                    aria-selected=${selectedId === id}
                                    aria-controls="results"
                                    tabindex=${selectedId === id ? 0 : -1}
                                    @click=${(event: MouseEvent) => {
                                        this._selectedId = id;
                                        (event.currentTarget as HTMLElement).scrollIntoView({
                                            block: "nearest",
                                            inline: "nearest",
                                        });
                                    }}
                                >
                                    <pl-icon icon=${icon}></pl-icon>
                                    <span class="ellipsis">${name}</span>
                                    <span class="small subtle">${count}</span>
                                </button>
                            `
                        )}
                    </div>
                </header>
                <pl-scroller
                    id="results"
                    role=${app.orgs.length ? "tabpanel" : "region"}
                    aria-label=${$l("Security Report")}
                    class="stretch vertically-padded"
                >
                    ${this._renderResults()}
                </pl-scroller>
            </div>
        `;
    }

    private _renderResults() {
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

        const items = this._items;
        return html`
            <div class="counts">
                ${app.account?.settings.securityReport.weakPasswords
                    ? this._renderSection(items, AuditType.WeakPassword)
                    : ""}
                ${app.account?.settings.securityReport.reusedPasswords
                    ? this._renderSection(items, AuditType.ReusedPassword)
                    : ""}
                ${app.account?.settings.securityReport.compromisedPaswords
                    ? this._renderSection(items, AuditType.CompromisedPassword)
                    : ""}
                ${app.account?.settings.securityReport.expiredItems
                    ? this._renderSection(items, AuditType.ExpiredItem)
                    : ""}
            </div>
        `;
    }

    private _renderSection(listItems: { item: VaultItem; vault: Vault }[], type: AuditType) {
        listItems = listItems.filter(({ item }) => item.auditResults.some((res) => res.type === type));
        return html`
            <section class="vertical layout count">
                <h2 class="center-aligning spacing horizontal layout">
                    <pl-icon icon="${iconForAudit(type)}" class="left-margined section-title"></pl-icon>
                    <div class="uppercase semibold section-title">${titleTextForAudit(type)}</div>
                    <div class="small bold subtle">${listItems.length}</div>
                    <div class="stretch"></div>
                    <pl-button class="subtle skinny transparent half-margined">
                        <pl-icon icon="info-round"></pl-icon>
                    </pl-button>
                    <pl-popover class="small double-padded max-width-20em"> ${descriptionForAudit(type)} </pl-popover>
                </h2>
                <div class="box stretch">
                    ${listItems.length
                        ? html`
                              <pl-list>
                                  ${listItems.slice(0, 5).map(
                                      (listItem) => html`
                                          <div
                                              class="list-item hover click"
                                              @click=${() => this.go(`items/${listItem.item.id}`)}
                                          >
                                              <pl-vault-item-list-item
                                                  .item=${listItem.item}
                                                  .vault=${listItem.vault}
                                                  class="none-interactive"
                                              ></pl-vault-item-list-item>
                                          </div>
                                      `
                                  )}
                              </pl-list>
                          `
                        : html`
                              <div class="small double-padded subtle text-centering">
                                  <pl-icon icon="audit-pass" class="inline"></pl-icon> ${$l("Nothing Found")}
                              </div>
                          `}
                    <pl-button
                        class="slim margined transparent"
                        @click=${() => this.go("items", { report: type })}
                        ?hidden=${listItems.length < 6}
                    >
                        <div>${$l("Show All")}</div>
                        <pl-icon icon="arrow-right" class="small left-margined"></pl-icon>
                    </pl-button>
                </div>
            </section>
        `;
    }
}
