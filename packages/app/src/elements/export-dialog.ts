import { optionRow, vaultOption } from "./select-options";
import { Vault } from "@padloc/core/src/vault";
import { translate as $l } from "@padloc/locale/src/translate";
import { saveFile } from "@padloc/core/src/platform";
import { stringToBytes } from "@padloc/core/src/encoding";
import JSZip from "jszip";
import { CSV, PBES2 } from "../lib/import";
import { supportedFormats, asCSV, asPBES2Container } from "../lib/export";
import { app } from "../globals";
import { prompt } from "../lib/dialog";
import { Select } from "./select";
import { Dialog } from "./dialog";
import { html } from "lit";
import { customElement, query } from "lit/decorators.js";

const ALL_VAULTS_OPTION = $l("All Vaults");

@customElement("pl-export-dialog")
export class ExportDialog extends Dialog<void, void> {
    @query("#formatSelect")
    private _formatSelect: Select<string>;
    @query("#vaultSelect")
    private _vaultSelect: Select<Vault | string>;

    renderContent() {
        const vault = this._vaultSelect?.value;
        const totalCount = app.vaults.reduce((count, vault) => count + vault.items.size, 0);
        const itemCount = vault instanceof Vault ? vault.items.size : totalCount;

        const vaults = vault instanceof Vault ? [vault] : app.vaults;
        const hasPasskeys = vaults.some((vault) => [...vault.items].some((item) => item.passkeys.length > 0));
        return html`
            ${this.renderHeader($l("Export Data"), "export")}
            <div class="dialog-body">
                <div class="padded dialog-fields vertical layout">
                    <pl-select
                        id="vaultSelect"
                        .options=${[
                            {
                                value: ALL_VAULTS_OPTION,
                                label: `${ALL_VAULTS_OPTION} (${totalCount})`,
                                content: optionRow("vaults", ALL_VAULTS_OPTION, undefined, totalCount),
                            },
                            ...app.vaults.map((vault) => vaultOption(vault, "export")),
                        ]}
                        .label=${$l("Target Vault")}
                        @change=${() => this.requestUpdate()}
                    >
                    </pl-select>

                    <pl-select
                        id="formatSelect"
                        .options=${supportedFormats.map(({ value, label }) => {
                            const encrypted = value === PBES2.value;
                            const description = encrypted ? $l("Password-protected") : $l("Unencrypted");
                            return {
                                value,
                                label: `${label} — ${description}`,
                                content: optionRow(encrypted ? "lock" : "unlock", label, description),
                            };
                        })}
                        .label=${$l("Format")}
                        @change=${() => this.requestUpdate()}
                    ></pl-select>

                    <div class="small padded" ?hidden=${this._formatSelect && this._formatSelect.value !== CSV.value}>
                        ${$l(
                            `WARNING: Exporting to CSV format will save your data without encryption of any kind which means it can be read by anyone. We strongly recommend exporting your data as a secure, encrypted file, instead!`
                        )}
                        ${hasPasskeys ? $l("CSV exports omit passkeys. Choose encrypted export to back them up.") : ""}
                    </div>
                </div>
            </div>
            <footer class="dialog-actions horizontal evenly stretching spacing layout">
                <pl-button class="primary" @click=${() => this._export()}>
                    ${$l("Export {0} Items", itemCount.toString())}
                </pl-button>
                <pl-button class="transparent" @click=${this.dismiss}> ${$l("Cancel")} </pl-button>
            </footer>
        `;
    }

    async show() {
        await this.updateComplete;
        this._formatSelect.value = PBES2.value;
        this._vaultSelect.value = app.mainVault!;
        return super.show();
    }

    private async _exportData(vault: Vault, password: string) {
        const items = [...vault.items];
        const date = new Date().toISOString().substring(0, 10);
        let data = "";
        let fileName = "";
        let type = "text/plain";

        switch (this._formatSelect.value) {
            case CSV.value:
                data = await asCSV(items);
                fileName = `${vault.name.replace(/ /g, "_")}_${date}.csv`;
                type = "text/csv";
                break;

            case PBES2.value:
                this.open = false;
                data = await asPBES2Container(items, password);
                fileName = `${vault.name.replace(/ /g, "_")}_${date}.pbes2`;
                break;

            default:
                return;
        }

        return {
            data,
            fileName,
            type,
        };
    }

    private async _export() {
        const vaultOption = this._vaultSelect.value!;

        // Ask for password once
        let password = "";
        if (this._formatSelect.value === PBES2.value) {
            this.open = false;
            password = await prompt($l("Please choose a password to protect this backup with!"), {
                title: $l("Choose Password"),
                type: "password",
                placeholder: "Enter Password",
                validate: async (val) => {
                    if (!val) {
                        throw $l("Please choose a password!");
                    }
                    return val;
                },
            });

            if (!password) {
                this.open = true;
                return;
            }

            const repeated = await prompt($l("Please repeat the password!"), {
                title: $l("Choose Password"),
                type: "password",
                placeholder: "Repeat Password",
                validate: async (val) => {
                    if (val !== password) {
                        throw $l("Password not repeated correctly!");
                    }
                    return val;
                },
            });

            if (!repeated) {
                this.open = true;
                return;
            }
        }

        if (vaultOption === ALL_VAULTS_OPTION) {
            const zip = new JSZip();

            const date = new Date().toISOString().substring(0, 10);
            let zipFileName = `All_Vaults_${date}.zip`;
            let zipFileType = "application/zip";

            for (const vault of app.vaults) {
                const result = await this._exportData(vault, password);
                if (result) {
                    const { data, fileName } = result;
                    zip.file(fileName, stringToBytes(data));
                }
            }

            const zipData = await zip.generateAsync({ type: "uint8array" });

            saveFile(zipFileName, zipFileType, zipData);
        } else {
            const result = await this._exportData(this._vaultSelect.value! as Vault, password);
            if (result) {
                const { data, fileName, type } = result;
                saveFile(fileName, type, stringToBytes(data));
            }
        }

        this.done();
    }
}
