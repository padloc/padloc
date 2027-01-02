import { translate as $l } from "@padloc/locale/src/translate";
import { fieldHover } from "@padloc/app/src/lib/hover-reveal";
import { alert } from "@padloc/app/src/lib/dialog";
import browser, { Runtime } from "webextension-polyfill";
import { isMessage, UnlockResponse } from "../lib/message";
import { Dialog } from "@padloc/app/src/elements/dialog";
import { debounce } from "@padloc/core/src/util";
import { bytesToBase64, base64ToBytes } from "@padloc/core/src/encoding";
import { preferences } from "../lib/preferences";
import { restrictStorageAccess } from "../lib/storage";
import { waitForPopupFocus } from "../lib/biometric";
import { VaultItem } from "@padloc/core/src/item";
import { approvalPopupParam } from "../lib/passkeys/protocol";
import { PasskeyApprovalDialog, verifyInline } from "./passkey-dialog";
import { extensionView, isSidebar } from "../globals";
import { viewButton } from "./view-button";
import { canRestorePath, persistentRoute, routeKey } from "../lib/view";
import { html } from "lit";
import { query } from "lit/decorators.js";
import "@padloc/app/src/elements/site-icon";
import { App } from "@padloc/app/src/elements/app";
import { BiometricHandoffController } from "../controllers/biometric-handoff";
import { SuggestionsController } from "../controllers/suggestions";
import type { SidebarNavigation } from "../lib/autofill/protocol";
import type { ExtensionItemsView } from "./item-elements";
import type { ExtensionMenu } from "./menu";
import type { ExtensionStart } from "./start";

const notifyStateChanged = debounce(() => {
    browser.runtime.sendMessage({
        type: "state-changed",
    });
}, 500);

export class ExtensionApp extends App {
    @query("pl-start")
    private _start: ExtensionStart;

    @query("pl-menu")
    private _menu: ExtensionMenu;

    protected declare _items: ExtensionItemsView;
    private _unlockId?: string;

    private readonly _suggestions = new SuggestionsController(this, {
        unlockId: () => this._unlockId,
        checkSidebar: () => this._checkSidebar(),
        selecting: () => !!this._items?.selecting,
        update: (suggestions) => {
            this._menu.suggestionSummary = suggestions?.summary;
            this._items.suggestions = suggestions;
        },
        showMatches: (destination) => this._showMatches(destination),
        firstPasskeyMatch: () => {
            if (!this._browsingAll && this.router.path === "items" && !this.router.params.search)
                this.router.go("items", { host: "true" }, true);
        },
    });

    protected _phoneNav() {
        return super._phoneNav(viewButton());
    }

    protected _libraryButtons() {
        const items = this._page === "items";
        const selected = this.router.params.host === "true";
        return html`
            <button
                aria-label=${$l("Current Tab")}
                aria-current=${items && selected ? "page" : "false"}
                @click=${this._openCurrentTab}
            >
                <pl-site-icon icon="web" .favicon=${this._suggestions.favicon}></pl-site-icon>
            </button>
            ${this._vaultsButton(items && !selected)}
        `;
    }

    private _browsingAll = false;

    protected _openVaults() {
        this._browsingAll = true;
        this._items?.resetList();
        super._openVaults();
    }

    private _openCurrentTab() {
        this._closeMenu();
        this._browsingAll = false;
        this._items?.resetList();
        this.go("items", { host: "true" });

        // A popup probe can expire while browsing another view. Keep the
        // selected filter even if the new probe finds no matching accounts.
        if (!isSidebar && !this._suggestions.hasActions && this.router.path === "items") void this._offerLogin(true);
    }

    private _showMatches(destination?: SidebarNavigation) {
        // Never interrupt edits, multi-select or a dialog in progress.
        if (/\/(edit|new)$/.test(this.router.path) || this._items?.selecting || this.classList.contains("dialog-open"))
            return;
        this._browsingAll = destination === "browseItems" || destination === "createItem";
        if (destination) {
            this._closeMenu();
            this._items?.resetList();
        }
        if (typeof destination === "object") {
            // The detail view's Back button keeps the current list filter.
            if (this.app.getItem(destination.itemId))
                this.router.go(`items/${encodeURIComponent(destination.itemId)}`, { host: "true" }, true);
        } else if (this._browsingAll) {
            this.router.go("items", {}, true);
            if (destination === "createItem") void this._newItem();
        } else if (destination || this._suggestions.hasMatches || this.router.params.host === "true") {
            this.router.go("items", { host: "true" }, true);
        }
    }

    private async _takeViewRoute() {
        const id = this._unlockId;
        if (!id || !extensionView || location.search || this.app.state.locked) return;
        const route = await extensionView.takeRoute(id).catch(() => undefined);
        if (route && id === this._unlockId && !this.app.state.locked) return route;
    }

    private async _offerLogin(preservePage?: boolean) {
        const id = this._unlockId;
        if (!id || location.search || this.app.state.locked) return;
        // A browser may show an existing sidebar document instead of loading
        // a new one. Pick up the switch there as well as on initial load.
        if (isSidebar && preservePage === undefined) {
            const route = await this._takeViewRoute();
            if (id !== this._unlockId || this.app.state.locked || !this.isConnected || document.hidden) return;
            if (route) {
                this.router.go(route.path, route.params, true);
                preservePage = true;
            }
        }
        if (preservePage) this._browsingAll = !this.router.params.host;
        await this._suggestions.start(id, preservePage);
    }

    private _passkeyApproval?: PasskeyApprovalDialog;
    private _isLocked = true;
    private _isLoggedIn = false;

    private _unlockEpoch = 0;
    private _lastActivitySent = 0;
    private readonly _biometric = new BiometricHandoffController(this, () => this._unlockEpoch);

    private readonly _verificationToken = new URLSearchParams(location.search).get("verify");
    private get _passkeyApprovalToken() {
        return new URLSearchParams(window.location.search).get(approvalPopupParam);
    }

    async _enableBiometricAuth(event: CustomEvent) {
        if (this._biometric.requiresHandoff) return this._biometric.openSetup();
        await super._enableBiometricAuth(event);
    }

    private _onMessage = (msg: unknown, sender: Runtime.MessageSender) => {
        if (sender.id !== browser.runtime.id || sender.tab) return;
        // A popup or biometric handoff can unlock a previously locked sidebar.
        // Reload the encrypted snapshot and request its key over the trusted channel.
        if (isSidebar && (msg as { type?: string })?.type === "unlockStateAvailable" && this.app.state.locked) {
            location.reload();
        }
        if (isMessage(msg) && msg.type === "unlockStateCleared") {
            this._lockPopup();
        }
    };

    private _activity = async (event?: Event) => {
        // A verification challenge must not extend the existing unlock.
        if (this.querySelector("pl-passkey-verification[open], pl-passkey-approval[open]")) return;
        if (isSidebar && (!event?.isTrusted || !document.hasFocus())) return;
        const id = this._unlockId;
        if (!id || Date.now() - this._lastActivitySent < 1000) {
            return;
        }
        this._lastActivitySent = Date.now();
        try {
            const valid = await browser.runtime.sendMessage({ type: "activity", unlockId: id });
            if (!valid && this._unlockId === id) {
                await this._lockPopup();
            }
        } catch (e) {
            await this._lockPopup();
        }
    };

    private _checkSidebar = async (): Promise<boolean> => {
        const id = this._unlockId;
        if (!isSidebar || !id || document.visibilityState !== "visible" || this.app.state.locked) return false;
        const valid = await browser.runtime.sendMessage({ type: "validateUnlock", unlockId: id }).catch(() => false);
        if (!valid && this._unlockId === id) await this._lockPopup();
        if (!valid || this._unlockId !== id || this.app.state.locked || document.hidden) return false;
        // Codes stay readable while the user types them into the focused page.
        this.style.removeProperty("--totp-visibility");
        return true;
    };

    private _concealCodes() {
        this.style.setProperty("--totp-visibility", "hidden");
    }

    private _visibilityChanged = () => {
        if (isSidebar) {
            if (document.visibilityState === "hidden") {
                fieldHover.end();
                this._concealCodes();
                this._suggestions.stop();
            } else
                void this._checkSidebar().then(() => {
                    if (this._unlockId && !this.app.state.locked) void this._offerLogin();
                });
            return;
        }
        if (document.visibilityState === "visible") {
            this._lastActivitySent = 0;
            this._activity();
        }
    };

    connectedCallback() {
        if (!isSidebar) this._startupUnlock.waitForFocus = waitForPopupFocus;
        browser.runtime.onMessage.addListener(this._onMessage);
        document.addEventListener("click", this._activity);
        document.addEventListener("keydown", this._activity);
        document.addEventListener("visibilitychange", this._visibilityChanged);
        if (isSidebar) {
            fieldHover.validate = this._checkSidebar;
            this._concealCodes();
            window.addEventListener("focus", this._checkSidebar);
        }
        super.connectedCallback();
    }

    disconnectedCallback() {
        browser.runtime.onMessage.removeListener(this._onMessage);
        document.removeEventListener("click", this._activity);
        document.removeEventListener("keydown", this._activity);
        document.removeEventListener("visibilitychange", this._visibilityChanged);
        if (isSidebar) {
            fieldHover.end();
            fieldHover.validate = undefined;
        }
        window.removeEventListener("focus", this._checkSidebar);
        super.disconnectedCallback();
    }

    private async _lockPopup() {
        this._startupUnlock.cancel();
        if (isSidebar) this._concealCodes();
        fieldHover.end();
        this._suggestions.stop();
        this._unlockEpoch++;
        this._unlockId = undefined;
        this._isLocked = true;
        Dialog.closeAll();
        await this.app.lock();
        if (this.app.state.loggedIn) {
            this.router.go("unlock");
        }
    }

    protected _applyTheme() {
        // The first Lit update can still be using the default settings.
        if (document.body.classList.contains("starting")) return;
        super._applyTheme();
        const { theme } = this.app.state.settings;
        const scheme = theme === "auto" ? "" : theme;
        if (document.documentElement.style.colorScheme === scheme) return;
        document.documentElement.style.colorScheme = scheme;
        try {
            localStorage.setItem("padloc-startup-theme", theme);
        } catch {
            // The startup hint is optional. The current view still uses the saved settings.
        }
    }

    async load() {
        // Routing may suspend rendering until after the first page opens.
        // Apply the stored theme as soon as the snapshot is ready.
        void this.app.loaded.then(() => {
            document.body.classList.remove("starting");
            this._applyTheme();
        });
        await restrictStorageAccess();
        await preferences.load(browser.storage.local, this.app.state);
        const passkeyApprovalToken = this._passkeyApprovalToken;
        const verifyToken = this._verificationToken;
        // Firefox's separate authentication window requires an explicit click.
        if (this._biometric.requiresHandoff || verifyToken || (location.search && !passkeyApprovalToken))
            this._startupUnlock.cancel();
        if (passkeyApprovalToken || verifyToken) {
            // Read the snapshot without starting a second popup sync. If
            // needed, the existing unlock screen takes over before approval.
            await this.app.load(false);
            this.classList.add("loaded");
            if (verifyToken) {
                await verifyInline(verifyToken);
                window.close();
                return;
            }
            const approval = (this._passkeyApproval = new PasskeyApprovalDialog());
            this.appendChild(approval);
            const promptForUnlock = await approval.connect(
                passkeyApprovalToken!,
                () => this.router.go("unlock", undefined, true),
                (id) => void this._openSavedPasskey(id)
            );
            if (!promptForUnlock) this._startupUnlock.cancel();
            return;
        }
        await this._loadPopup();
    }

    private async _openSavedPasskey(id: string) {
        this._passkeyApproval?.remove();
        this._passkeyApproval = undefined;
        history.replaceState(history.state, "", browser.runtime.getURL("popup.html") + location.hash);
        // Load the worker's saved snapshot before opening the item.
        await this._loadPopup(id);
    }

    private async _loadPopup(savedPasskeyId?: string) {
        await super.load();
        const view = extensionView;
        if (view) {
            view.canSwitch = () => {
                // A view switch destroys the document. Honor the app's normal
                // unsaved-change guards without passing draft values between views.
                if (window.dispatchEvent(new Event("beforeunload", { cancelable: true }))) return true;
                void alert($l("Save or cancel your changes before switching views."), {
                    title: $l("Changes"),
                    type: "warning",
                });
                return false;
            };
            view.getRoute = () => {
                if (!this._unlockId || this.app.state.locked || location.search) return;
                const { path, params } = this.router;
                if (!canRestorePath(path)) return;
                return { path, params, unlockId: this._unlockId };
            };
            view.preferred = preferences.current.openPadlocIn;
            this.app.publish();
        }

        if (this.app.state.locked) {
            const epoch = this._unlockEpoch;
            const unlockState = (await browser.runtime.sendMessage({
                type: "requestMasterKey",
            })) as UnlockResponse | null;
            if (unlockState?.masterKey && epoch === this._unlockEpoch) {
                // Restoration is not a new unlock: never send the key back to
                // recreate unlock state after the previous unlock has expired.
                this._unlockId = unlockState.id;
                this._isLocked = false;
                await this.app.unlockWithMasterKey(base64ToBytes(unlockState.masterKey));
                if (epoch !== this._unlockEpoch) {
                    await this._lockPopup();
                } else {
                    this._start.quickBlooms = true;
                }
            }
        }

        const transferred = !savedPasskeyId && (await this._takeViewRoute());
        const routerState = transferred || (await this._getRouterState());
        if (savedPasskeyId) {
            this.router.go(`items/${encodeURIComponent(savedPasskeyId)}`, {}, true);
            await this._saveRouterState();
        } else if (!this.app.state.locked && routerState.path === "unlock") {
            // A helper can finish authentication without going through the
            // unlock view's navigation. Never restore a stale lock screen over
            // an account whose session key was already restored successfully.
            const { next, ...params } = routerState.params;
            this.router.go(next || "items", params, true);
            await this._saveRouterState();
        } else {
            this.router.go(routerState.path, routerState.params, true);
        }

        this.router.addEventListener("route-changed", () => this._saveRouterState());
        this.router.addEventListener("params-changed", () => this._saveRouterState());

        this._biometric.ready();
        if (!savedPasskeyId) void this._offerLogin(!!transferred);
    }

    async stateChanged() {
        if (this._verificationToken) return;
        if (this._passkeyApprovalToken) {
            this.requestUpdate();
            const { locked, loggedIn } = this.app.state;
            if (this._passkeyApproval?.waitingForUnlock && this._isLocked && !locked) {
                this._isLocked = false;
                void this._unlocked();
            }
            this._isLocked = locked;
            if (this._isLoggedIn && !loggedIn) this._loggedOut();
            this._isLoggedIn = loggedIn;
            return;
        }
        super.stateChanged();
        this._suggestions.rebind();
        notifyStateChanged();
        if (this._isLocked !== this.app.state.locked) {
            this._isLocked = this.app.state.locked;
            this._isLocked ? this._locked() : this._unlocked();
        }

        if (this._isLoggedIn !== this.app.state.loggedIn) {
            this._isLoggedIn = this.app.state.loggedIn;
            if (!this._isLoggedIn) this._loggedOut();
        }
    }

    async _unlocked() {
        if (!this.state.account || !this.state.account.masterKey) {
            return;
        }
        const epoch = this._unlockEpoch;
        const accountId = this.state.account.id;
        const masterKey = bytesToBase64(this.state.account.masterKey);
        const passkeyApproval = this._passkeyApproval?.waitingForUnlock ? this._passkeyApproval : undefined;
        this._wrapper.classList.toggle("active", true);
        try {
            await this.app.save();
            if (epoch !== this._unlockEpoch || this.app.state.locked) {
                return;
            }
            if (passkeyApproval) {
                // Drain the unlock screen's sync before the worker takes over.
                // Only the background remains unlocked for passkey approval.
                await this.app.lock();
                if (epoch !== this._unlockEpoch) return;
            }
            const unlockState = (await browser.runtime.sendMessage({
                type: "unlocked",
                accountId,
                masterKey,
                ...(this._biometric.token ? { handoffToken: this._biometric.token } : {}),
            })) as UnlockResponse | null;
            if (epoch === this._unlockEpoch && unlockState) {
                this._unlockId = unlockState.id;
                passkeyApproval?.resume(unlockState.id);
                if (!passkeyApproval) void this._offerLogin();
                this._biometric.complete(unlockState.id);
            } else {
                await this._lockPopup();
                this._biometric.abort();
            }
        } catch (e) {
            await this._lockPopup();
            this._biometric.abort();
        }
    }

    _locked() {
        if (isSidebar) this._concealCodes();
        fieldHover.end();
        this._suggestions.stop();
        this._unlockEpoch++;
        this._unlockId = undefined;
        browser.runtime.sendMessage({
            type: "locked",
        });
    }

    _loggedOut() {
        browser.runtime.sendMessage({
            type: "loggedOut",
        });
    }

    private async _getRouterState() {
        const saved = await browser.storage.local.get(routeKey);
        return persistentRoute(saved[routeKey]);
    }

    private async _saveRouterState() {
        await browser.storage.local.set({ [routeKey]: persistentRoute(this.router) });
    }

    protected _fieldDragged(e: CustomEvent<{ item: VaultItem; index: number; event: DragEvent }>) {
        super._fieldDragged(e);

        const event = e.detail.event;
        if (isSidebar || event.defaultPrevented) return;

        const dragleave = () => {
            document.body.style.width = "0";
            document.body.style.height = "0";
            document.body.style.opacity = "0";
        };

        const dragend = () => {
            document.body.style.width = "";
            document.body.style.height = "";
            document.body.style.opacity = "1";
            document.removeEventListener("dragleave", dragleave);
        };

        document.addEventListener("dragleave", dragleave, { once: true });
        event.currentTarget!.addEventListener("dragend", dragend, { once: true });
    }
}
