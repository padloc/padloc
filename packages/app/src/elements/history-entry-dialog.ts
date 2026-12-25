import { translate as $l } from "@padloc/locale/src/translate";
import { AccountID } from "@padloc/core/src/account";
import { Field, FIELD_DEFS, VaultItem } from "@padloc/core/src/item";
import { confirm } from "../lib/dialog";
import { Dialog } from "./dialog";
import { html, css } from "lit";
import { customElement } from "lit/decorators.js";
import { formatDateFromNow, formatDateTime } from "../lib/util";
import { Vault } from "@padloc/core/src/vault";
import { app } from "../globals";
import { until } from "lit/directives/until.js";

export function historyRestoreLabel(restoredFrom: Date) {
    return $l("Restored from {0}", formatDateTime(restoredFrom));
}

export function historyByline(vault: Vault, updatedBy: AccountID) {
    const member = vault.org && app.getOrg(vault.org.id)?.getMember({ accountId: updatedBy });
    if (member) {
        const name = member.name?.trim();
        const emailSuffix = name ? ` <${member.email}>` : "";
        const [before, after] = $l("by {0}").split("{0}");
        return html`${before}<span class="semibold">${name || member.email}</span>${emailSuffix}${after}`;
    }
    const editor = updatedBy && updatedBy === app.account?.id ? $l("You") : $l("Unknown user");
    return $l("by {0}", editor);
}

@customElement("pl-history-entry-dialog")
export class HistoryEntryDialog extends Dialog<{ item: VaultItem; vault: Vault; historyIndex: number }, boolean> {
    private _item: VaultItem;

    private _vault: Vault;

    private _historyIndex: number;

    private get _historyEntry() {
        return this._item.history[this._historyIndex];
    }

    static styles = [
        ...Dialog.styles,
        css`
            :host {
                --pl-dialog-max-width: 30em;
            }

            .metadata {
                display: grid;
                grid-template-columns: max-content minmax(0, 1fr);
            }

            .metadata > * {
                align-content: center;
                padding-block: var(--spacing);
                border-bottom: 1px solid var(--border-color);
                overflow-wrap: anywhere;
            }

            .section-header {
                padding-inline: calc(2 * var(--spacing));
            }

            .tags {
                gap: var(--spacing);
            }

            .tags .tag {
                box-sizing: border-box;
                max-width: 100%;
                white-space: normal;
            }

            .fields .list-item {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr);
                column-gap: 0.25em;
                padding: 0.8em 1.3em;
                overflow-wrap: anywhere;
            }

            .field-value {
                grid-column: 2;
            }
        `,
    ];

    renderContent() {
        if (!this._historyEntry) {
            return html``;
        }

        const { updated, updatedBy, name, restoredFrom } = this._historyEntry;

        return html`
            <div class="padded vertical layout fit-vertically">
                <div class="margined horizontal start-aligning layout">
                    <pl-icon icon=${restoredFrom ? "restore" : "history"} style="font-size: 2em;"></pl-icon>
                    <div class="stretch left-margined">
                        <div class="small highlighted">${this._vault.label} / ${this._item.name}</div>

                        <div class="large regular">${formatDateTime(updated)}</div>

                        <div class="small subtle break-words">
                            <span class="semibold"> ${until(formatDateFromNow(updated))} </span>
                            ${historyByline(this._vault, updatedBy)}
                        </div>
                        ${restoredFrom
                            ? html`<div class="small subtle">${historyRestoreLabel(restoredFrom)}</div>`
                            : null}
                    </div>
                </div>

                <pl-scroller class="stretch">
                    <div class="spacing vertical layout">
                        <div class="metadata">
                            <h2 class="section-header">
                                <span class="subtle">
                                    <pl-icon icon="text" class="inline small light"></pl-icon>
                                    ${$l("Name")}
                                </span>
                            </h2>
                            <div>
                                ${name !== this._item.name
                                    ? html`<s class="strikethrough">${this._item.name || $l("<Unnamed>")}</s> ${name}`
                                    : name || $l("<Unnamed>")}
                            </div>
                            <h2 class="section-header">
                                <span class="subtle">
                                    <pl-icon icon="tags" class="inline small light"></pl-icon>
                                    ${$l("Tags")}
                                </span>
                            </h2>
                            <div>${this._renderTags()}</div>
                        </div>
                        ${this._renderFields()}
                    </div>
                </pl-scroller>

                <div class="horizontal evenly stretching spacing layout top-margined">
                    <pl-button class="primary" @click=${() => this._restore()}> ${$l("Restore")} </pl-button>
                    <pl-button class="transparent" @click=${this.dismiss}> ${$l("Cancel")} </pl-button>
                </div>
            </div>
        `;
    }

    async show({ item, vault, historyIndex }: { item: VaultItem; vault: Vault; historyIndex: number }) {
        this._item = item;
        this._vault = vault;
        this._historyIndex = historyIndex;

        return super.show();
    }

    private _renderTags() {
        const added = this._item.tags.filter((tag) => !this._historyEntry.tags.includes(tag));
        const removed = this._historyEntry.tags.filter((tag) => !this._item.tags.includes(tag));
        const unchanged = this._historyEntry.tags.filter((tag) => this._item.tags.includes(tag));

        return html`
            <div class="tags tiny wrapping horizontal center-aligning layout">
                ${!this._item.tags.length && removed.length ? html`<s class="subtle">[${$l("no tags")}]</s>` : null}
                ${unchanged.map(
                    (tag) => html`<div class="tag"><pl-icon icon="tag" class="inline"></pl-icon> ${tag}</div>`
                )}
                ${added.map(
                    (tag) => html`
                        <div class="tag">
                            <s><pl-icon icon="tag" class="inline"></pl-icon> ${tag}</s>
                        </div>
                    `
                )}
                ${removed.map(
                    (tag) => html`<div class="tag highlighted">
                        <pl-icon icon="tag" class="inline"></pl-icon> ${tag}
                    </div>`
                )}
                ${!this._historyEntry.tags.length ? html`<span class="subtle">[${$l("no tags")}]</span>` : null}
            </div>
        `;
    }

    private _renderFields() {
        const current = this._item.fields;
        const previous = this._historyEntry.fields;
        return html`
            <div class="fields">
                <h2 class="subtle bottom-margined animated section-header">
                    <pl-icon icon="field" class="inline small light"></pl-icon>
                    ${$l("Fields")}
                </h2>
                <pl-list class="border-top block">
                    ${current.map((field, index) => this._renderField(field, previous[index]))}
                    ${previous.slice(current.length).map((field) => this._renderField(undefined, field))}
                </pl-list>
            </div>
        `;
    }

    private _renderField(current?: Field, previous?: Field) {
        const value = (field: Field) => field.value || html`<span class="subtle">[${$l("no value")}]</span>`;
        const icon = (field: Field) => (FIELD_DEFS[field.type] || FIELD_DEFS.text).icon;
        const renamed = current && previous && current.name !== previous.name;
        return html`
            <div class="list-item ${current ? "" : "bold"}">
                <div class="highlighted small">
                    <pl-icon icon=${icon(current || previous!)} class="inline"></pl-icon>
                </div>
                <div class="highlighted small bottom-margined">
                    ${current && (!previous || renamed) ? html`<s class="right-padded">${current.name}</s>` : null}
                    ${renamed ? html`<pl-icon icon=${icon(previous)} class="inline"></pl-icon>` : null}
                    ${previous?.name} ${!current ? `(${$l("restore")})` : null}
                </div>
                <div class="field-value">
                    ${current && (!previous || current.value !== previous.value)
                        ? html`<s class="right-padded">${value(current)}</s>`
                        : null}
                    ${previous ? value(previous) : null}
                </div>
            </div>
        `;
    }

    private async _restore() {
        this.open = false;
        if (
            await confirm(
                $l("Are you sure you want to restore your item to this version?"),
                $l("Restore"),
                $l("Cancel"),
                { title: $l("Restore Version"), icon: "history" }
            )
        ) {
            this.done(true);
        } else {
            this.open = true;
        }
    }
}
