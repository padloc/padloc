import { DirectorySettings, UpdateDirectorySettingsParams } from "@padloc/core/src/directory";
import { ProvisioningStatus } from "@padloc/core/src/provisioning";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { setClipboard } from "../lib/clipboard";
import { alert, confirm } from "../lib/dialog";
import { checkFeatureDisabled } from "../lib/provisioning";
import { formatDateTime } from "../lib/util";
import { StateMixin } from "../mixins/state";
import { mixins, shared } from "../styles";
import "./button";
import "./drawer";
import "./icon";
import "./popover";
import "./toggle-button";

@customElement("pl-directory-settings")
export class DirectorySettingsView extends StateMixin(LitElement) {
    @property()
    orgId = "";

    @state()
    private _settings?: DirectorySettings;

    @state()
    private _busy = false;

    @state()
    private _showToken = false;

    @state()
    private _error = false;

    private _requestId = 0;
    private _orgRevision?: string;
    private _lastSync?: Date;

    private get _org() {
        const account = this.app.account;
        if (!this.isConnected || this.state.locked || !account) return;
        // Owners can still inspect and disable a saved connection after the provider is removed.
        const org = this.app.getOrg(this.orgId);
        return org?.isActiveOwner(account) ? org : undefined;
    }

    private get _feature() {
        const info = this.app.authInfo;
        if (!info?.supportsDirectorySync) return;
        const policy = info.provisioning?.orgs.find((entry) => entry.orgId === this.orgId);
        if (policy?.status !== ProvisioningStatus.Active || policy.features.directorySync.hidden) return;
        return policy.features.directorySync;
    }

    protected willUpdate(changes: Map<string, unknown>) {
        const org = this._org;
        if (changes.has("orgId") || !org) this._clear();
        if (!org || this._busy || this._error) return;

        // Directory activity can change without a new Space revision.
        if (!this._settings || this._orgRevision !== org.revision || this._lastSync !== this.state.stats.lastSync) {
            void this._load();
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this._clear();
    }

    private _clear() {
        this._requestId++;
        this._showToken = false;
        this._settings = undefined;
        this._busy = false;
        this._error = false;
    }

    private _load() {
        return this._runAction((id) => this.app.api.getDirectorySettings(id));
    }

    private async _runAction(action: (id: string) => Promise<DirectorySettings>) {
        const org = this._org;
        if (this._busy || !org) return;
        const request = ++this._requestId;
        const isCurrent = () => request === this._requestId && this._org?.id === org.id;
        this._orgRevision = org.revision;
        this._lastSync = this.state.stats.lastSync;
        this._busy = true;
        this._error = false;
        try {
            const result = await action(org.id);
            if (!isCurrent()) return;
            if (result.secretToken !== this._settings?.secretToken) this._showToken = false;
            this._settings = result;
        } catch (error) {
            if (!isCurrent()) return;
            this._showToken = false;
            this._settings = undefined;
            this._error = true;
            await alert(error.message || $l("Something Went Wrong"), { type: "warning" });
        } finally {
            if (request === this._requestId) this._busy = false;
        }
    }

    private async _toggleSync(enable: boolean) {
        const id = this.orgId;
        this.requestUpdate();
        const feature = this._feature;
        if (this._busy || (enable && (!feature || checkFeatureDisabled(feature, true)))) return;
        const confirmed = await confirm(
            enable
                ? $l(
                      "Do you want to enable Directory Sync via SCIM for this Space? You will be given a unique URL to provide to your Active Directory or LDAP server for synchronizing and provisioning members."
                  )
                : $l(
                      "Do you want to disable Directory Sync? Your members will no longer be automatically synchronized and provisioned."
                  ),
            $l("Confirm"),
            $l("Cancel"),
            { title: enable ? $l("Enable Directory Sync") : $l("Disable Directory Sync"), icon: "refresh" }
        );
        if (!confirmed || id !== this.orgId || (enable && this._feature?.disabled !== false)) return;
        await this._runAction(async (orgId) => {
            let settings = new DirectorySettings();
            if (enable)
                settings = await this.app.api.updateDirectorySettings(new UpdateDirectorySettingsParams({ orgId }));
            else await this.app.api.disableDirectorySync(orgId);
            await this.app.fetchOrg({ id: orgId });
            return settings;
        });
    }

    private async _rotateToken() {
        const id = this.orgId;
        if (
            !this._busy &&
            (await confirm(
                $l(
                    "The current SCIM token will stop working immediately. Update your identity provider with the new token to resume synchronization."
                ),
                $l("Rotate SCIM Token"),
                $l("Cancel"),
                { type: "destructive" }
            )) &&
            id === this.orgId &&
            this._feature?.disabled === false &&
            this._settings?.canRotate
        ) {
            await this._runAction((orgId) => this.app.api.rotateDirectoryToken(orgId));
        }
    }

    static styles = [
        shared,
        css`
            :host {
                display: contents;
            }

            .directory-label {
                ${mixins.inputLabel}
            }

            .directory-errors {
                box-sizing: border-box;
                width: max-content;
                max-width: min(23em, calc(100vw - 3em));
                max-height: calc(50% - 2em);
                overflow-wrap: anywhere;
            }

            code {
                display: block;
                overflow-wrap: anywhere;
                white-space: normal;
                user-select: text;
            }
        `,
    ];

    private _renderField(label: string, value: string, { secret = false, canRotate = false } = {}) {
        const copyLabel = $l("Copy {0}", label);
        const masked = secret && !this._showToken;
        const toggleLabel = masked ? $l("Show secret token") : $l("Hide secret token");
        return html`<div class="vertically-padded half-spacing center-aligning horizontal layout">
            <div class="stretch collapse horizontally-padded">
                <div class="tiny directory-label">${label}</div>
                <code class="small left-padded">${masked ? "••••••••••••" : value}</code>
            </div>
            ${secret && canRotate
                ? html`<pl-button
                      class="transparent round slim"
                      .label=${$l("Rotate SCIM Token")}
                      title=${$l("Rotate SCIM Token")}
                      ?disabled=${this._busy}
                      @click=${this._rotateToken}
                  >
                      <pl-icon icon="refresh"></pl-icon>
                  </pl-button>`
                : ""}
            ${secret
                ? html`<pl-button
                      class="transparent round slim disable-toggle-styling"
                      .label=${toggleLabel}
                      title=${toggleLabel}
                      .toggled=${this._showToken}
                      @click=${() => (this._showToken = !this._showToken)}
                  >
                      <pl-icon icon=${masked ? "show" : "hide"}></pl-icon>
                  </pl-button>`
                : ""}
            <pl-button
                class="transparent round slim"
                .label=${copyLabel}
                title=${copyLabel}
                @click=${() => setClipboard(value, label)}
            >
                <pl-icon icon="copy"></pl-icon>
            </pl-button>
        </div>`;
    }

    private _renderActivity({ lastUpdate, recentErrors }: DirectorySettings) {
        const errorLabel = $l("Recent sync errors");
        return html`<div class="horizontal center-aligning layout">
            <div class="padded stretch collapse">
                <div class="tiny directory-label">${$l("Last directory update")}</div>
                <div class="small left-padded" aria-live="polite">
                    ${lastUpdate ? formatDateTime(lastUpdate) : $l("No updates recorded")}
                </div>
            </div>
            ${recentErrors.length
                ? html`
                      <pl-button
                          class="transparent slim"
                          .label=${`${errorLabel} (${recentErrors.length})`}
                          title=${errorLabel}
                      >
                          <span class="negative highlighted horizontal half-spacing center-aligning layout">
                              <pl-icon icon="warning" aria-hidden="true"></pl-icon>
                              <span class="small semibold">${recentErrors.length}</span>
                          </span>
                      </pl-button>
                      <pl-popover class="directory-errors scrolling" .preferAlignment=${["top-left", "bottom-left"]}>
                          <h3 class="padded uppercase semibold section-title">${errorLabel}</h3>
                          <ul>
                              ${recentErrors.map(
                                  (error, i) => html`<li
                                      class="small padded horizontal spacing layout ${i ? "border-top" : ""}"
                                  >
                                      <pl-icon icon="warning" aria-hidden="true"></pl-icon>
                                      <div class="stretch">
                                          <time datetime=${error.time}>${formatDateTime(error.time)}</time>
                                          <div class="subtle">
                                              ${error.operation}${error.status ? ` · HTTP ${error.status}` : ""}
                                          </div>
                                          <div>${error.detail}</div>
                                      </div>
                                  </li>`
                              )}
                          </ul>
                      </pl-popover>
                  `
                : ""}
        </div>`;
    }

    render() {
        if (!this._org) return;
        const settings = this._settings;
        const feature = this._feature;
        if (!this._error && (!settings || (!feature && !settings.enabled))) return;

        return html`
            <section class="vertically-margined bottom-padded">
                <h2 class="padded uppercase semibold section-title">${$l("Directory Sync")}</h2>
                ${settings
                    ? html`<div class="vertical spacing layout">
                          ${feature
                              ? html`<pl-toggle-button
                                    .active=${live(settings.enabled)}
                                    .label=${$l("Enable Directory Sync")}
                                    reverse
                                    @change=${(e: CustomEvent<{ value: boolean }>) => this._toggleSync(e.detail.value)}
                                ></pl-toggle-button>`
                              : html`<pl-button ?disabled=${this._busy} @click=${() => this._toggleSync(false)}>
                                    ${$l("Disable Directory Sync")}
                                </pl-button>`}
                          ${settings.enabled ? this._renderActivity(settings) : ""}
                          ${feature && settings.secretToken
                              ? html`<pl-drawer .collapsed=${!settings.enabled}>
                                    ${this._renderField($l("Tenant URL"), settings.url)}
                                    ${this._renderField($l("Secret Token"), settings.secretToken, {
                                        secret: true,
                                        canRotate: settings.canRotate && !feature.disabled,
                                    })}
                                </pl-drawer>`
                              : ""}
                      </div>`
                    : html`<pl-button @click=${this._load}>${$l("Retry")}</pl-button>`}
            </section>
        `;
    }
}
