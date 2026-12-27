import { pillGroup, pillStyles } from "./pill-group";
import type { Settings } from "@padloc/core/src/app";
import "./button";
import "./scroller";
import { css, html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { getPlatform } from "@padloc/core/src/platform";
import { customElement, query, state } from "lit/decorators.js";
import { shared } from "../styles";
import { ToggleButton } from "./toggle-button";
import "./popover";
import "./icon";

@customElement("pl-settings-extension")
export class SettingsExtension extends StateMixin(LitElement) {
    static styles = [
        shared,
        pillStyles,
        css`
            .pill-group {
                width: 100%;
            }
            .pill-group > button {
                flex: 1 1 auto;
                min-width: 0;
                justify-content: center;
                padding-inline: 0.65em;
            }
            .pill-group .ellipsis {
                white-space: normal;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @query("#badgeButton")
    private _badgeButton: ToggleButton;

    @query("#highlightButton")
    private _highlightButton?: ToggleButton;

    @state()
    private _site?: { origin: string; muted: boolean };

    protected stateChanged() {
        super.stateChanged();
        const url = this.state.context.browser?.url;
        const origin = url?.startsWith("https://") ? new URL(url).origin : undefined;
        if (this._site?.origin === origin) return;
        this._site = undefined;
        if (origin) void this._updateSite(origin);
    }

    private async _updateSite(origin: string, next?: boolean) {
        const muted = await getPlatform().inlineIconMuted?.(origin, next);
        if (muted !== undefined && this.state.context.browser?.url === origin) this._site = { origin, muted };
    }

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener("change", () => this._updateSettings());
    }

    private _updateSettings() {
        this.app.setSettings({
            extensionHighlight: this._highlightButton?.active ?? this.state.settings.extensionHighlight,
            extensionBadge: this._badgeButton.active,
        });
    }

    render() {
        const picker =
            process.env.PL_EXTENSION_BROWSER === "chromium" && process.env.PL_EXTENSION_INLINE_PICKER === "1";
        const mode = this.state.settings.extensionInline;
        const label = picker ? $l("Inline button") : $l("Show Padloc on sign-in fields");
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
                        <div class="padded small semibold">${label}</div>
                        ${pillGroup<Settings["extensionInline"]>({
                            label,
                            className: "small",
                            options: picker
                                ? [
                                      { id: "never", name: $l("Hide Button") },
                                      { id: "click", name: $l("Expand on Click") },
                                      { id: "focus", name: $l("Expand on Focus") },
                                  ]
                                : [
                                      { id: "always", name: $l("Always") },
                                      { id: "focus", name: $l("On focus") },
                                      { id: "never", name: $l("Never") },
                                  ],
                            selected:
                                picker && mode === "always" ? "focus" : !picker && mode === "click" ? "always" : mode,
                            onSelect: (extensionInline) => this.app.setSettings({ extensionInline }),
                        })}
                        ${picker || mode === "never"
                            ? null
                            : process.env.PL_EXTENSION_BROWSER === "chromium"
                            ? html`
                                  <div class="padded small semibold">${$l("When clicked")}</div>
                                  ${pillGroup<Settings["extensionInlineAction"]>({
                                      label: $l("When clicked"),
                                      className: "small",
                                      options: [
                                          { id: "sidebar", name: $l("Open in sidebar") },
                                          { id: "popup", name: $l("Open popup") },
                                      ],
                                      selected: this.state.settings.extensionInlineAction,
                                      onSelect: (extensionInlineAction) =>
                                          this.app.setSettings({ extensionInlineAction }),
                                  })}
                              `
                            : html`<p class="padded small subtle">
                                  ${$l("The icon opens Padloc. Choose an account in the browser popup to fill it.")}
                              </p>`}
                        ${this.state.settings.extensionInline !== "never" && this._site
                            ? html`
                                  <pl-button
                                      class="slim transparent"
                                      @click=${() => this._updateSite(this._site!.origin, !this._site!.muted)}
                                  >
                                      ${this._site.muted
                                          ? $l("Show the icon on this site")
                                          : $l("Hide the icon here until browser restart")}
                                  </pl-button>
                                  <div class="tiny subtle text-centering">${this._site.origin}</div>
                              `
                            : null}
                    </section>
                    <section class="vertically-margined">
                        <pl-toggle-button
                            id="highlightButton"
                            .active=${this.state.settings.extensionHighlight}
                            .label=${$l("Highlight matching inputs on hover")}
                            reverse
                        ></pl-toggle-button>
                        <p class="padded small subtle">
                            ${$l(
                                "Hover over a fillable field in Padloc to outline its input on the page. Websites can detect the highlight and infer that you have a matching field."
                            )}
                        </p>
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
