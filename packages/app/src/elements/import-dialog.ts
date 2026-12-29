import { optionRow, vaultOption } from "./select-options";
import { Vault } from "@padloc/core/src/vault";
import { FIELD_DEFS, FieldType, VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import * as imp from "../lib/import";
import { prompt, alert } from "../lib/dialog";
import { app } from "../globals";
import { Select } from "./select";
import { Input } from "./input";
import { Dialog } from "./dialog";
import { vaultItemRow, vaultItemRowStyles } from "./items-list";
import { inputLabel } from "../styles/mixins";
import "./button";
import "./toggle-button";
import "./virtual-list";
import { customElement, query, state } from "lit/decorators.js";
import { html, css, nothing } from "lit";

@customElement("pl-import-dialog")
export class ImportDialog extends Dialog<File, void> {
    @query("#vaultSelect")
    private _vaultSelect: Select<Vault>;

    @query("input[type=file]")
    private _picker: HTMLInputElement;

    @state() private _data?: imp.ImportData;
    @state() private _fileName = "";
    @state() private _error = "";
    @state() private _columns: imp.ImportCSVColumn[] = [];
    @state() private _header = true;
    @state() private _showValues = false;
    @state() private _preview?: { items: VaultItem[]; vault: Vault };
    @state() private _multiSelect = false;
    // CSV mapping generates fresh IDs. Track exclusions by source row across Back and Show Preview.
    private _excluded = new Set<number>();
    private _request = 0;
    private _detected?: imp.ImportFormat;

    static styles = [
        ...Dialog.styles,
        vaultItemRowStyles,
        css`
            :host {
                --pl-dialog-max-width: 34em;
            }
            .preview-header {
                padding: var(--spacing);
                padding-left: calc(2 * var(--spacing));
            }
            pl-virtual-list {
                display: block;
                position: relative;
                min-height: 0;
                border-bottom: 1px solid var(--border-color);
            }
            .file-label {
                ${inputLabel}
            }
            .file-row > pl-icon {
                margin-inline-start: 0.4em;
            }
            .file-info {
                min-width: 0;
                overflow-wrap: anywhere;
            }
            .column-mapping {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr);
                gap: var(--spacing);
            }
            .column-mapping > * {
                grid-column: 1 / -1;
            }
            .column-mapping > h2 {
                display: grid;
                grid-template-columns: subgrid;
                align-items: center;
            }
            .column-mapping > .sample-values {
                grid-column: 2;
                padding-bottom: var(--spacing);
            }
            #formatSelect {
                --padding: 0em;
                --vertical-padding: 0;
                width: fit-content;
                max-width: 100%;
            }
        `,
    ];

    private _renderFormat(data: imp.ImportData) {
        if (!data.rows) {
            return html`<div class="small subtle">${data.format.label}</div>`;
        }

        // CSV users can switch between automatic detection and manual mapping here.
        const formats = [
            imp.CSV,
            ...imp.csvFormats.filter(
                (format) => format === this._detected || (this._detected === imp.CSV && format.headerless)
            ),
        ];
        return html`
            <pl-select
                id="formatSelect"
                class="transparent small subtle"
                .accessibleLabel=${$l("Format")}
                .options=${formats.map((format) => {
                    const label = format === imp.CSV ? $l("Custom CSV") : format.label;
                    return { value: format, label, content: html`<span class="regular ellipsis">${label}</span>` };
                })}
                .value=${data.format}
                @change=${(e: Event) => this._changeFormat((e.target as Select<imp.CSVFormat>).value!)}
            ></pl-select>
        `;
    }

    private _fileIcon() {
        if (/\.(zip|1pux)$/i.test(this._fileName)) return "file-archive";
        if (/\.(json|xml)$/i.test(this._fileName)) return "file-code";
        if (this._data?.unlock) return "lock";
        return "file-text";
    }

    renderContent() {
        const data = this._data;
        const manual = data?.format === imp.CSV;
        const count = manual ? data.rows!.length - Number(this._header) : data?.items.length || 0;
        const vaults = app.vaults.filter((vault) => app.isEditable(vault));
        return html`
            ${this._preview
                ? this._renderPreview(this._preview.items, this._preview.vault)
                : this.renderHeader($l("Import Data"), "import")}
            <div class="dialog-body" ?hidden=${!!this._preview}>
                <div class="padded dialog-fields vertical layout">
                    <div>
                        <label class="file-label tiny" for="importFile">${$l("Select File")}</label>
                        <input
                            id="importFile"
                            type="file"
                            hidden
                            accept="text/plain,.csv,.tsv,.txt,.pls,.set,.pbes2,.1pux,.json,.xml,.zip"
                            @change=${this._pickFile}
                        />
                        <div class="file-row horizontal spacing center-aligning layout">
                            ${this._fileName
                                ? html`
                                      <pl-icon class="large" .icon=${this._fileIcon()}></pl-icon>
                                      <div class="file-info stretch" aria-live="polite">
                                          <div class="file-name regular ellipsis" title=${this._fileName}>
                                              ${this._fileName}
                                          </div>
                                          ${data ? this._renderFormat(data) : nothing}
                                      </div>
                                  `
                                : nothing}
                            <pl-button
                                class=${this._fileName ? "round" : "stretch"}
                                .label=${$l("Choose file")}
                                @click=${() => this._picker.click()}
                            >
                                <pl-icon icon=${this._fileName ? "edit" : "upload"}></pl-icon>
                                ${this._fileName
                                    ? nothing
                                    : html`<span class="left-half-margined">${$l("Choose file")}</span>`}
                            </pl-button>
                        </div>
                    </div>
                    ${this._error
                        ? html`<div class="small negative padded" role="alert">${this._error}</div>`
                        : nothing}
                    ${data && !count && !this._error
                        ? html`<div class="small padded" role="status">${$l("No items found in this file.")}</div>`
                        : nothing}
                    <pl-select
                        id="vaultSelect"
                        .options=${vaults.map((vault) => vaultOption(vault, "write"))}
                        .label=${$l("Target Vault")}
                    ></pl-select>
                    ${manual ? this._renderColumns() : nothing}
                    ${data && !data.unlock
                        ? html`<div class="small subtle padded">
                              ${$l(
                                  "Attachments and passkeys are excluded. After checking your imported items, delete the unencrypted export."
                              )}
                          </div>`
                        : nothing}
                </div>
            </div>
            ${this._preview
                ? nothing
                : html`
                      <footer class="dialog-actions horizontal evenly stretching spacing layout">
                          <pl-button
                              @click=${this._showPreview}
                              class="primary"
                              ?disabled=${!count || !vaults.length || this.loading}
                          >
                              ${$l("Show Preview")}
                          </pl-button>
                          <pl-button class="transparent" @click=${this.dismiss}>${$l("Cancel")}</pl-button>
                      </footer>
                  `}
        `;
    }

    private _renderPreview(items: VaultItem[], vault: Vault) {
        const count = items.length - this._excluded.size;
        const title = $l("Import Preview");
        const multiSelectLabel = $l("Select Items");
        const selectionLabel = this._excluded.size ? $l("Select All") : $l("Deselect All");
        return html`
            <header class="dialog-header preview-header horizontal center-aligning layout">
                <div class="large semibold stretch horizontal layout center-aligning half-spacing">
                    <pl-icon class="title-icon" icon="show"></pl-icon>
                    <span>${title}</span>
                </div>
                <pl-button
                    ?hidden=${!this._multiSelect}
                    class="transparent"
                    .label=${selectionLabel}
                    title=${selectionLabel}
                    @click=${() => {
                        if (this._excluded.size) this._excluded.clear();
                        else this._excluded = new Set(items.keys());
                        this.requestUpdate();
                    }}
                >
                    <pl-icon icon="checkall"></pl-icon>
                </pl-button>
                <pl-button
                    class="transparent"
                    .label=${multiSelectLabel}
                    title=${multiSelectLabel}
                    .toggled=${this._multiSelect}
                    @click=${() => (this._multiSelect = !this._multiSelect)}
                >
                    <pl-icon icon="list-check"></pl-icon>
                </pl-button>
            </header>
            <pl-virtual-list
                role=${this._multiSelect ? "group" : "list"}
                aria-label=${title}
                itemSelector=".list-item"
                style="height: ${Math.min(items.length, 5) * 6.5}em"
                .data=${items}
                .renderItem=${(item: VaultItem, index: number) =>
                    vaultItemRow(
                        { item, vault },
                        () => {
                            if (this._excluded.has(index)) this._excluded.delete(index);
                            else this._excluded.add(index);
                            this.requestUpdate();
                        },
                        { importPreview: true, multiSelect: this._multiSelect, selected: !this._excluded.has(index) }
                    )}
            ></pl-virtual-list>
            <footer class="dialog-actions horizontal evenly stretching spacing layout">
                <pl-button @click=${this._import} class="primary" ?disabled=${!count || this.loading}>
                    ${!count ? $l("Import") : count === 1 ? $l("Import 1 Item") : $l("Import {0} Items", String(count))}
                </pl-button>
                <pl-button class="transparent" @click=${() => (this._preview = undefined)} ?disabled=${this.loading}>
                    ${$l("Back")}
                </pl-button>
            </footer>
        `;
    }

    private _renderSampleValues(column: imp.ImportCSVColumn) {
        if (!this._showValues || !column.values.length) return nothing;
        return html`<span class="sample-values tag-list tiny regular">
            ${column.values.map((value) => html`<span class="tag ellipsis">${value}</span>`)}
        </span>`;
    }

    private _columnIcon({ type }: imp.ImportCSVColumn) {
        if (type === "name") return "text";
        if (type === "tags") return "tags";
        return type === "skip" ? "cancel" : FIELD_DEFS[type].icon;
    }

    private _renderColumns() {
        const fieldTypes = Object.values(FIELD_DEFS).map(({ type, name, icon }) => {
            const description = type === FieldType.Totp ? $l("Generates rotating codes") : undefined;
            return {
                value: type as string,
                label: description ? `${name} — ${description}` : name,
                content: optionRow(icon, name, description),
            };
        });
        const skip = $l("Ignore/skip this column");
        fieldTypes.push({ value: "skip", label: skip, content: optionRow("cancel", skip) });
        const options = this._columns.map((column, value) => {
            const number = $l("Column {0}", String(value + 1));
            const title = this._header ? `${column.name} (${number})` : number;
            const samples = this._showValues ? column.values : [];
            return {
                value,
                title,
                label: samples.length ? `${title} — ${samples.join(", ")}` : title,
                content: html`<span class="option-grid stretch">
                    <pl-icon icon=${this._columnIcon(column)} aria-hidden="true"></pl-icon>
                    <span class="ellipsis">${this._header ? column.name : number}</span>
                    ${this._header
                        ? html`<span class="small subtle rounded bg-dark horizontally-half-padded">${number}</span>`
                        : nothing}
                    ${this._renderSampleValues(column)}
                </span>`,
            };
        });
        const name = this._columns.findIndex((c) => c.type === "name");
        const tags = this._columns.findIndex((c) => c.type === "tags");
        return html`
            <div class="small padded">${$l("Choose the correct column names and types for each column below.")}</div>
            <pl-toggle-button
                .label=${$l("First row contains field names")}
                reverse
                .active=${this._header}
                @change=${(e: CustomEvent) => this._resetColumns(e.detail.value)}
            ></pl-toggle-button>
            <pl-toggle-button
                .label=${$l("Show sample values")}
                reverse
                .active=${this._showValues}
                @change=${(e: CustomEvent) => (this._showValues = e.detail.value)}
            ></pl-toggle-button>
            <pl-select
                .label=${$l("Name Column")}
                .options=${options}
                .value=${name}
                @change=${(e: Event) => this._assignColumn("name", (e.target as Select<number>).value!)}
            ></pl-select>
            <pl-select
                .label=${$l("Tags Column")}
                .options=${[
                    { label: $l("None"), value: -1, content: optionRow("cancel", $l("None")) },
                    ...options.map((o) => ({ ...o, disabled: o.value === name })),
                ]}
                .value=${tags}
                @change=${(e: Event) => this._assignColumn("tags", (e.target as Select<number>).value!)}
            ></pl-select>
            ${this._columns.map((column, index) =>
                column.type === "name" || column.type === "tags"
                    ? nothing
                    : html`
                          <div class="column-mapping top-padded">
                              <h2 class="section-title section-header horizontally-half-padded">
                                  <pl-icon class="inline" icon=${this._columnIcon(column)} aria-hidden="true"></pl-icon>
                                  <span class="ellipsis">${options[index].title}</span>
                              </h2>
                              ${this._renderSampleValues(column)}
                              <pl-input
                                  .label=${$l("Field Name")}
                                  .placeholder=${$l("Enter field name")}
                                  .value=${column.displayName}
                                  ?hidden=${column.type === "skip"}
                                  @change=${(e: Event) =>
                                      (column.displayName = (e.target as Input).value || column.name)}
                              ></pl-input>
                              <pl-select
                                  .label=${$l("Field Type")}
                                  .options=${fieldTypes}
                                  .value=${column.type}
                                  @change=${(e: Event) => {
                                      column.type = (e.target as Select<FieldType | "skip">).value!;
                                      this.requestUpdate();
                                  }}
                              ></pl-select>
                          </div>
                      `
            )}
        `;
    }

    private _assignColumn(type: "name" | "tags", index: number) {
        const previous = this._columns.find((c) => c.type === type);
        if (previous) previous.type = FieldType.Text;
        if (index !== -1) this._columns[index].type = type;
        this.requestUpdate();
    }

    private _resetColumns(header: boolean) {
        if (header !== this._header) this._excluded.clear();
        this._header = header;
        this._columns = imp.csvColumns(this._data!.rows!, header);
    }

    private async _changeFormat(format: imp.CSVFormat) {
        this._excluded.clear();
        const rows = this._data!.rows!;
        const request = ++this._request;
        this._error = "";
        this._showValues = false;
        this._data = { format, rows, items: [] };
        if (format === imp.CSV) {
            this._resetColumns(this._header);
            return;
        }
        try {
            const items = await imp.importCSV(rows, format);
            if (request === this._request) this._data = { format, items, rows };
        } catch {
            if (request === this._request) this._error = $l("This file does not match the selected format.");
        }
    }

    async show(file?: File) {
        const result = super.show();
        await this.updateComplete;
        this._vaultSelect.value =
            this._vaultSelect.options.find(({ value }) => value === app.mainVault)?.value ??
            this._vaultSelect.options[0]?.value;
        if (file) await this._load(file);
        return result;
    }

    protected done() {
        ++this._request;
        this._preview = undefined;
        this._excluded.clear();
        this._data = undefined;
        this._columns = [];
        this._fileName = "";
        this._error = "";
        this.loading = false;
        super.done();
    }

    private _pickFile() {
        const file = this._picker.files?.[0];
        this._picker.value = "";
        if (file) this._load(file);
    }

    private async _load(file: File) {
        const request = ++this._request;
        this._multiSelect = false;
        this._excluded.clear();
        this._fileName = file.name;
        this._data = undefined;
        this._columns = [];
        this._showValues = false;
        this._error = "";
        this.loading = true;
        try {
            const data = await imp.readImport(file);
            if (request !== this._request) return;
            if (data.unlock) {
                this.open = false;
                const password = await prompt($l("This file is protected by a password."), {
                    title: $l("Enter Password"),
                    placeholder: $l("Enter Password"),
                    type: "password",
                    validate: async (pwd: string) => {
                        try {
                            data.items = await data.unlock!(pwd);
                        } catch {
                            throw $l("Wrong Password");
                        }
                        return pwd;
                    },
                });
                if (request !== this._request) return;
                this.open = true;
                if (password === null) {
                    this.done();
                    return;
                }
            }
            this._detected = data.format;
            this._data = data;
            if (data.rows) {
                this._header =
                    data.format === imp.CSV
                        ? imp.hasCSVHeader(data.rows[0])
                        : !imp.csvFormats.some((format) => format === data.format && format.headerless);
                if (data.format === imp.CSV) this._resetColumns(this._header);
            }
        } catch {
            if (request === this._request) {
                this._data = undefined;
                this._error = $l(
                    "Could not read this file. Check the export format and use an unencrypted file for other password managers."
                );
            }
        } finally {
            if (request === this._request) this.loading = false;
        }
    }

    private async _showPreview() {
        const vault = this._vaultSelect.value;
        const data = this._data;
        if (!vault || !data || this.loading || this._preview) return;
        const request = ++this._request;
        this.loading = true;
        try {
            const items =
                data.format === imp.CSV ? await imp.mapCSV(data.rows!, this._columns, this._header) : data.items;
            if (request === this._request && items.length) this._preview = { items, vault };
        } catch (error) {
            if (request === this._request) await alert(error.message, { title: $l("Import Data"), type: "warning" });
        } finally {
            if (request === this._request) this.loading = false;
        }
    }

    private async _import() {
        if (!this._preview || this.loading) return;
        const { vault } = this._preview;
        const items = this._preview.items.filter((_, index) => !this._excluded.has(index));
        if (!items.length) return;
        this.loading = this.preventDismiss = true;
        try {
            await app.addItems(items, vault);
            this.done();
            alert($l("Successfully imported {0} items.", String(items.length)), {
                title: $l("Import Complete"),
                type: "success",
            });
        } catch (error) {
            await alert(error.message, { title: $l("Import Data"), type: "warning" });
        } finally {
            this.loading = this.preventDismiss = false;
        }
    }
}
