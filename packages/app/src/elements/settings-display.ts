import { pillGroup, pillStyles } from "./pill-group";
import "./button";
import "./scroller";
import { html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement, query } from "lit/decorators.js";
import { shared } from "../styles";
import { Settings } from "@padloc/core/src/app";
import { ToggleButton } from "./toggle-button";
import "./popover";
import "./icon";

@customElement("pl-settings-display")
export class SettingsDisplay extends StateMixin(LitElement) {
    static styles = [shared, pillStyles];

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

                <pl-scroller class="stretch">
                    <section class="margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Theme")}</h2>
                        ${pillGroup<Settings["theme"]>({
                            label: $l("Theme"),
                            options: [
                                { id: "auto", name: $l("System"), icon: "theme-auto" },
                                { id: "light", name: $l("Light"), icon: "theme-light" },
                                { id: "dark", name: $l("Dark"), icon: "theme-dark" },
                            ],
                            selected: this.state.settings.theme,
                            onSelect: (theme) => this.app.setSettings({ theme }),
                        })}
                    </section>

                    <section class="margined">
                        <h2 class="padded semibold horizontal center-aligning layout">
                            <div class="uppercase stretch section-title">${$l("Favicons")}</div>
                            <pl-icon icon="info-round" class="subtle"></pl-icon>
                            <pl-popover trigger="hover" class="small double-padded regular" style="max-width: 20em">
                                ${$l(
                                    "If this option is enabled, {0} will automatically load and display website icons for vault items that have at least one URL field.",
                                    process.env.PL_APP_NAME!
                                )}
                            </pl-popover>
                        </h2>
                        <pl-toggle-button
                            id="faviconsButton"
                            .active=${this.state.settings.favicons}
                            .label=${$l("Enable Favicons")}
                            reverse
                        ></pl-toggle-button>
                    </section>

                    <section class="margined">
                        <h2 class="padded semibold horizontal center-aligning layout">
                            <div class="uppercase stretch section-title">${$l("Masked Fields")}</div>
                            <pl-icon icon="info-round" class="subtle"></pl-icon>
                            <pl-popover trigger="hover" class="small double-padded regular" style="max-width: 20em">
                                ${$l(
                                    `If this option is enabled, masked fields such as passwords or credit card numbers will be unmasked when you move your mouse over them. Disable this option if you would rather use an explicit button.`
                                )}
                            </pl-popover>
                        </h2>
                        <pl-toggle-button
                            id="unmaskFieldsOnHoverButton"
                            .active=${this.state.settings.unmaskFieldsOnHover}
                            .label=${$l("Reveal On Hover")}
                            reverse
                        ></pl-toggle-button>
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
