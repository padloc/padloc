import "./button";
import "./scroller";
import { html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement, query } from "lit/decorators.js";
import { shared } from "../styles";
import { ToggleButton } from "./toggle-button";
import "./popover";
import "./icon";

@customElement("pl-settings-extension")
export class SettingsExtension extends StateMixin(LitElement) {
    static styles = [shared];

    @query("#badgeButton")
    private _badgeButton: ToggleButton;

    @query("#inlineButton")
    private _inlineButton: ToggleButton;

    @query("#pickerButton")
    private _pickerButton?: ToggleButton;

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener("change", () => this._updateSettings());
    }

    private _updateSettings() {
        this.app.setSettings({
            extensionInline: this._inlineButton.active,
            extensionInlinePicker: this._pickerButton?.active ?? this.state.settings.extensionInlinePicker,
            extensionBadge: this._badgeButton.active,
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
                        <pl-icon icon="extension" class="wide-only"></pl-icon>
                        <div class="stretch ellipsis">${$l("Extension")}</div>
                    </div>
                </header>

                <pl-scroller class="stretch settings-content">
                    <section class="vertically-margined">
                        <h2 class="padded semibold horizontal center-aligning layout">
                            <div class="uppercase stretch section-title">${$l("Badge")}</div>
                            <pl-icon icon="info-round" class="subtle"></pl-icon>
                            <pl-popover trigger="hover" class="small double-padded regular" style="max-width: 20em">
                                ${$l(
                                    "If this option is enabled, the extension icon will show a badge with the number of matching items (if any) for the currently active tab. NOTE: Changing this setting can take up to a minute to take effect."
                                )}
                            </pl-popover>
                        </h2>
                        <div class="vertical spacing layout">
                            <pl-toggle-button
                                id="badgeButton"
                                .active=${this.state.settings.extensionBadge}
                                .label=${$l("Enable Badge")}
                                reverse
                            >
                            </pl-toggle-button>
                        </div>
                    </section>
                    <section class="vertically-margined">
                        <h2 class="padded semibold uppercase section-title">${$l("Autofill")}</h2>
                        <pl-toggle-button
                            id="inlineButton"
                            .active=${this.state.settings.extensionInline}
                            .label=${$l("Show Padloc on sign-in fields")}
                            reverse
                        ></pl-toggle-button>
                        ${process.env.PL_EXTENSION_BROWSER === "chromium" && this.state.settings.extensionInline
                            ? html`<pl-toggle-button
                                  id="pickerButton"
                                  .active=${this.state.settings.extensionInlinePicker}
                                  .label=${$l("Choose accounts beside sign-in fields")}
                                  reverse
                              ></pl-toggle-button>`
                            : null}
                        ${process.env.PL_EXTENSION_BROWSER === "chromium" &&
                        this.state.settings.extensionInline &&
                        this.state.settings.extensionInlinePicker
                            ? html`<p class="padded small subtle">
                                  ${$l("Unlocking and passkeys always open in the browser popup.")}
                              </p>`
                            : html`<p class="padded small subtle">
                                  ${$l("The icon opens Padloc. Choose an account in the browser popup to fill it.")}
                              </p>`}
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
