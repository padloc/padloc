import "./button";
import "./scroller";
import { html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { dialog } from "../lib/dialog";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement } from "lit/decorators.js";
import { shared } from "../styles";
import { ImportDialog } from "./import-dialog";
import { ExportDialog } from "./export-dialog";

@customElement("pl-settings-tools")
export class SettingsTools extends StateMixin(LitElement) {
    @dialog("pl-import-dialog")
    private _importDialog: ImportDialog;

    @dialog("pl-export-dialog")
    private _exportDialog: ExportDialog;

    private _export() {
        this._exportDialog.show();
    }

    static styles = [shared];

    render() {
        return html`
            <div class="fullbleed vertical layout stretch background">
                <header class="padded center-aligning horizontal layout">
                    <pl-button class="transparent back-button" @click=${() => router.go("settings")}>
                        <pl-icon icon="backward"></pl-icon>
                    </pl-button>
                    <div
                        class="header-title settings-title half-margined stretch horizontal spacing center-aligning layout"
                    >
                        <pl-icon icon="tools" class="wide-only"></pl-icon>
                        <div class="stretch ellipsis">${$l("Tools")}</div>
                    </div>
                </header>

                <pl-scroller class="stretch settings-content">
                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Import / Export")}</h2>
                        <div class="vertical spacing layout">
                            <pl-button @click=${() => this._importDialog.show()}>
                                <pl-icon icon="import" class="right-margined"></pl-icon>
                                <div>${$l("Import...")}</div>
                            </pl-button>

                            <pl-button @click=${() => this._export()}>
                                <pl-icon icon="export" class="right-margined"></pl-icon>
                                <div>${$l("Export...")}</div>
                            </pl-button>
                        </div>
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
