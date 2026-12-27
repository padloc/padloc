import type { Select } from "./select";
import "./select";
import { alert } from "../lib/dialog";
import type { Settings } from "@padloc/core/src/app";
import "./button";
import "./scroller";
import { html, LitElement } from "lit";
import { StateMixin } from "../mixins/state";
import { router } from "../globals";
import { translate as $l } from "@padloc/locale/src/translate";
import { getPlatform } from "@padloc/core/src/platform";
import { customElement, state } from "lit/decorators.js";
import { shared } from "../styles";
import type { ToggleButton } from "./toggle-button";
import "./toggle-button";
import "./icon";

@customElement("pl-settings-extension")
export class SettingsExtension extends StateMixin(LitElement) {
    static styles = [shared];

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

    private async _changeView(e: Event) {
        const select = e.currentTarget as Select<"popup" | "sidebar">;
        const view = getPlatform().extensionView;
        if (!select.value || !view) return;
        try {
            await view.open(select.value);
        } catch {
            select.value = view.preferred;
            await alert($l("Could not switch views. Please try again."), { type: "warning" });
        }
    }

    render() {
        const picker =
            process.env.PL_EXTENSION_BROWSER === "chromium" && process.env.PL_EXTENSION_INLINE_PICKER === "1";
        const mode = this.state.settings.extensionInline;
        const view = getPlatform().extensionView;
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
                    ${view
                        ? html` <section class="vertically-margined">
                              <h2 class="padded uppercase semibold section-title">${$l("Open Padloc In")}</h2>
                              <pl-select
                                  .accessibleLabel=${$l("Open Padloc In")}
                                  .options=${[
                                      { value: "popup", label: $l("Popup") },
                                      { value: "sidebar", label: $l("Sidebar") },
                                  ]}
                                  .value=${view.preferred}
                                  @change=${this._changeView}
                              ></pl-select>
                          </section>`
                        : null}
                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${label}</h2>
                        <pl-select
                            .accessibleLabel=${label}
                            .options=${picker
                                ? [
                                      { value: "never", label: $l("Hide Button") },
                                      { value: "click", label: $l("Expand on Click") },
                                      { value: "focus", label: $l("Expand on Focus") },
                                  ]
                                : [
                                      { value: "always", label: $l("Always") },
                                      { value: "focus", label: $l("On focus") },
                                      { value: "never", label: $l("Never") },
                                  ]}
                            .value=${picker && mode === "always"
                                ? "focus"
                                : !picker && mode === "click"
                                ? "always"
                                : mode}
                            @change=${(e: Event) => {
                                const extensionInline = (e.currentTarget as Select<Settings["extensionInline"]>).value;
                                if (extensionInline) void this.app.setSettings({ extensionInline });
                            }}
                        ></pl-select>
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
                        <h2 class="padded uppercase semibold section-title">${$l("Autofill")}</h2>
                        <div class="padded small subtle">
                            ${$l(
                                "Hover over a fillable field in Padloc to outline its input on the page. Websites can detect the highlight and infer that you have a matching field."
                            )}
                        </div>
                        <pl-toggle-button
                            .active=${this.state.settings.extensionHighlight}
                            .label=${$l("Highlight matching inputs on hover")}
                            @change=${(e: Event) =>
                                this.app.setSettings({ extensionHighlight: (e.currentTarget as ToggleButton).active })}
                            reverse
                        ></pl-toggle-button>
                    </section>
                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Badge")}</h2>
                        <div class="padded small subtle">
                            ${$l("Show the number of matching items on the toolbar icon.")}
                        </div>
                        <pl-toggle-button
                            .active=${this.state.settings.extensionBadge}
                            .label=${$l("Enable Badge")}
                            @change=${(e: Event) =>
                                this.app.setSettings({ extensionBadge: (e.currentTarget as ToggleButton).active })}
                            reverse
                        ></pl-toggle-button>
                    </section>
                </pl-scroller>
            </div>
        `;
    }
}
