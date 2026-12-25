import { pillGroup, pillStyles } from "./pill-group";
import "./button";
import "./scroller";
import { html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement, query } from "lit/decorators.js";
import { shared } from "../styles";
import { formatTheme } from "../lib/util";
import { Settings } from "@padloc/core/src/app";
import { ToggleButton } from "./toggle-button";
import "./icon";

@customElement("pl-settings-display")
export class SettingsDisplay extends StateMixin(LitElement) {
    static styles = [shared, pillStyles];

    @query("#showItemListFieldsButton")
    private _showItemListFieldsButton: ToggleButton;

    @query("#unmaskListFieldsOnHoverButton")
    private _unmaskListFieldsOnHoverButton: ToggleButton;

    @query("#faviconsButton")
    private _faviconsButton: ToggleButton;

    @query("#unmaskFieldsOnHoverButton")
    private _unmaskFieldsOnHoverButton: ToggleButton;

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener("change", () => this._updateSettings());
    }

    private _updateSettings() {
        this.app.setSettings({
            showItemListFields: this._showItemListFieldsButton.active,
            unmaskListFieldsOnHover: this._unmaskListFieldsOnHoverButton.active,
            favicons: this._faviconsButton.active,
            unmaskFieldsOnHover: this._unmaskFieldsOnHoverButton.active,
        });
    }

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
                        <pl-icon icon="display" class="wide-only"></pl-icon>
                        <div class="stretch ellipsis">${$l("Display")}</div>
                    </div>
                </header>

                <pl-scroller class="stretch settings-content">
                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Theme")}</h2>
                        ${pillGroup<Settings["theme"]>({
                            label: $l("Theme"),
                            options: [
                                { id: "auto", name: formatTheme("auto"), icon: "theme-auto" },
                                { id: "light", name: formatTheme("light"), icon: "theme-light" },
                                { id: "dark", name: formatTheme("dark"), icon: "theme-dark" },
                            ],
                            selected: this.state.settings.theme,
                            onSelect: (theme) => this.app.setSettings({ theme }),
                        })}
                    </section>

                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("List View")}</h2>
                        <div class="small subtle padded">
                            ${$l("Show fields below each item name. Turn this off for a more compact list.")}
                        </div>
                        <pl-toggle-button
                            id="showItemListFieldsButton"
                            .active=${this.state.settings.showItemListFields}
                            .label=${$l("Show Fields")}
                            reverse
                        ></pl-toggle-button>
                        <div class="small subtle padded top-margined">
                            ${$l("Reveal a masked field when you hover over it in the vault item list.")}
                        </div>
                        <pl-toggle-button
                            id="unmaskListFieldsOnHoverButton"
                            .active=${this.state.settings.unmaskListFieldsOnHover}
                            .label=${$l("Reveal Masked Fields on Hover")}
                            reverse
                        ></pl-toggle-button>
                        <div class="small subtle padded top-margined">
                            ${$l("Automatically load website icons for items with a URL.")}
                        </div>
                        <pl-toggle-button
                            id="faviconsButton"
                            .active=${this.state.settings.favicons}
                            .label=${$l("Enable Favicons")}
                            reverse
                        ></pl-toggle-button>
                    </section>

                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Detail View")}</h2>
                        <div class="small subtle padded">
                            ${$l(
                                "Reveal masked values such as passwords and credit card numbers when you hover over them."
                            )}
                        </div>
                        <pl-toggle-button
                            id="unmaskFieldsOnHoverButton"
                            .active=${this.state.settings.unmaskFieldsOnHover}
                            .label=${$l("Reveal Masked Fields on Hover")}
                            reverse
                        ></pl-toggle-button>
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
