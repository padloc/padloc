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
import { getPlatform, type PasskeyVerificationMode } from "@padloc/core/src/platform";
import { customElement, state } from "lit/decorators.js";
import { shared } from "../styles";
import type { ToggleButton } from "./toggle-button";
import "./toggle-button";
import "./icon";

@customElement("pl-settings-extension")
export class SettingsExtension extends StateMixin(LitElement) {
    static styles = [shared];

    @state() private _mode?: PasskeyVerificationMode;
    @state() private _changing = false;
    private _watching?: string;
    private _unsubscribe?: () => void;
    private _readVersion = 0;

    protected stateChanged() {
        super.stateChanged();
        const verification = getPlatform().passkeyVerification;
        const id = verification && !this.state.locked ? this.app.account?.id : undefined;
        if (id === this._watching) return;
        this._unsubscribe?.();
        this._watching = id;
        this._mode = undefined;
        this._unsubscribe = id ? verification?.subscribe(id, () => void this._readMode()) : undefined;
        if (id) void this._readMode();
    }

    disconnectedCallback() {
        this._unsubscribe?.();
        this._watching = undefined;
        this._mode = undefined;
        super.disconnectedCallback();
    }

    private async _readMode() {
        const account = this.app.account;
        const platform = getPlatform().passkeyVerification;
        if (!platform || !account || account.locked) return;
        const version = ++this._readVersion;
        const mode = await platform.mode(account, this.app.remembersMasterKey);
        if (version === this._readVersion && this._watching === account.id) this._mode = mode;
    }

    private async _changeVerification(e: Event) {
        const select = e.currentTarget as Select<PasskeyVerificationMode>;
        const mode = select.value;
        const id = this._watching;
        if (!mode || !id || !this._mode || this._changing || mode === this._mode) return;
        select.value = this._mode;
        this._changing = true;
        try {
            await getPlatform().passkeyVerification?.manage(id, mode);
        } catch {
            await alert($l("Could not open passkey verification."), {
                title: $l("Passkey Verification"),
                type: "warning",
            });
        } finally {
            await this._readMode();
            this._changing = false;
        }
    }

    private async _changeView(e: Event) {
        const select = e.currentTarget as Select<"popup" | "sidebar">;
        const view = getPlatform().extensionView;
        if (!select.value || !view) return;
        try {
            await view.open(select.value);
        } catch {
            select.value = view.preferred;
            await alert($l("Could not switch views. Please try again."), {
                title: $l("Open Padloc In"),
                type: "warning",
            });
        }
    }

    render() {
        const picker =
            process.env.PL_EXTENSION_BROWSER === "chromium" && process.env.PL_EXTENSION_INLINE_PICKER === "1";
        const mode = this.state.settings.extensionInline;
        const view = getPlatform().extensionView;
        const label = $l("Auto-Fill Button");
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
                              <div class="padded small subtle">
                                  ${picker
                                      ? $l(
                                            'Choose where Padloc should open when you click the extension icon in the toolbar or select "Open In Padloc" from the autofill menu.'
                                        )
                                      : $l(
                                            "Choose where Padloc should open when you click the extension icon in the toolbar."
                                        )}
                              </div>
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
                        <div class="padded small subtle">
                            ${picker
                                ? $l(
                                      "The auto-fill button appears next to supported input fields on the page, allowing you to quickly auto-fill usernames, passwords and 2FA codes without opening Padloc."
                                  )
                                : $l(
                                      "The auto-fill button appears next to supported input fields on the page and opens Padloc."
                                  )}
                        </div>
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
                    </section>
                    <section class="vertically-margined">
                        <h2 class="padded uppercase semibold section-title">${$l("Autofill From App")}</h2>
                        <div class="padded small subtle">
                            ${$l("Fill supported usernames, passwords and 2FA codes from within the app.")}
                        </div>
                        <pl-toggle-button
                            .active=${this.state.settings.extensionAutofillFromApp}
                            .label=${$l("Enable Auto-Fill")}
                            @change=${(e: Event) =>
                                this.app.setSettings({
                                    extensionAutofillFromApp: (e.currentTarget as ToggleButton).active,
                                })}
                            reverse
                        ></pl-toggle-button>
                    </section>
                    ${getPlatform().clearFrameApprovals
                        ? html`<section class="vertically-margined">
                              <h2 class="padded uppercase semibold section-title">${$l("Embedded Sign-In Forms")}</h2>
                              <div class="padded small subtle">
                                  ${$l(
                                      "Forget all approvals for embedded forms in this browser. Padloc will ask again before filling on another origin."
                                  )}
                              </div>
                              <pl-button
                                  class="wide"
                                  @click=${async () => {
                                      const title = $l("Embedded Sign-In Forms");
                                      try {
                                          await getPlatform().clearFrameApprovals!();
                                      } catch {
                                          await alert($l("Could not clear approvals. Please try again."), {
                                              title,
                                              type: "warning",
                                          });
                                          return;
                                      }
                                      await alert($l("Embedded form approvals cleared."), { title, type: "success" });
                                  }}
                                  >${$l("Clear Approvals")}</pl-button
                              >
                          </section>`
                        : ""}
                    ${getPlatform().passkeyVerification
                        ? html`<section class="vertically-margined">
                              <h2 class="padded uppercase semibold section-title">${$l("Passkey Verification")}</h2>
                              <div class="padded small subtle">
                                  ${this._mode === "session"
                                      ? $l(
                                            "Anyone with access to your unlocked vault can use your passkeys, even when a website requires verification."
                                        )
                                      : $l(
                                            "Choose how Padloc verifies you when a website requires it. This setting applies only to this browser and does not change how you unlock Padloc."
                                        )}
                              </div>
                              <pl-select
                                  .accessibleLabel=${$l("Passkey Verification")}
                                  .options=${[
                                      { value: "session", label: $l("No extra verification") },
                                      { value: "biometric", label: $l("Use biometric verification") },
                                      { value: "password", label: $l("Require Master Password") },
                                  ]}
                                  .disabled=${!this._mode || this._changing}
                                  .value=${this._mode ?? null}
                                  @change=${this._changeVerification}
                              ></pl-select>
                          </section>`
                        : null}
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
