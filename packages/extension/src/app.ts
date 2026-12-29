import { translate as $l } from "@padloc/locale/src/translate";
import { authenticate, getPlatformAuthType } from "@padloc/core/src/platform";
import { AuthPurpose } from "@padloc/core/src/auth";
import { fieldHover } from "@padloc/app/src/lib/hover-reveal";
import { alert } from "@padloc/app/src/lib/dialog";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { isMessage, UnlockResponse } from "./message";
import { Dialog } from "@padloc/app/src/elements/dialog";
import { App } from "@padloc/app/src/elements/app";
import { debounce } from "@padloc/core/src/util";
import { bytesToBase64, base64ToBytes } from "@padloc/core/src/encoding";
import { appAutofillChange, restrictStorageAccess } from "./storage";
import { VaultItem } from "@padloc/core/src/item";
import { approvalPopupParam } from "./passkeys/protocol";
import { PasskeyApprovalDialog, verifyInline } from "./passkeys/dialog";

import { Sidebar, isSidebar, viewButton, extensionView } from "./sidebar";
import { canRestorePath, persistentRoute, preferredView, routeKey, viewKey } from "./view";
import { pickerOrigin } from "./autofill/options";
import { offerSetup } from "./autofill/totp-dialog";
import { canAutofill, isItemDetail } from "./autofill/list";
import { ListSession } from "./autofill/list-session";
import type { FieldFocus, SidebarNavigation } from "./autofill/protocol";

const notifyStateChanged = debounce(() => {
    browser.runtime.sendMessage({
        type: "state-changed",
    });
}, 500);

export class ExtensionApp extends App {
    private _sidebar?: Sidebar;
    private _passkeyApproval?: PasskeyApprovalDialog;

    private _listSession?: ListSession;

    protected _extraNavigationAction(wide = false): ReturnType<typeof viewButton> {
        return viewButton(wide);
    }

    private _stopSidebar() {
        this._savedCode = undefined;
        this._sidebar?.stop();
        this._sidebar = undefined;
        this._listSession?.close();
        this._listSession = undefined;
    }

    private _browsingAll = false;

    protected _openVaults() {
        this._closeMenu();
        this._browsingAll = false;
        this._items?.resetList();
        const actions = this._items?.activeTabActions;
        const matches = this._matchingItems.length || actions?.additionalItems.length;
        this.go("items", matches ? { host: "true" } : {});

        // A popup probe can expire while browsing another view. The sidebar
        // keeps its own live subscription to the active document.
        if (!isSidebar && !actions && this.router.path === "items") void this._offerLogin();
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
        } else if (destination || this._matchingItems.length) this.router.go("items", { host: "true" }, true);
        else if (this.router.params.host) this.router.go("items", {}, true);
    }

    private _connectList(id: string, tab: Tabs.Tab, field?: FieldFocus) {
        this._listSession?.close();
        if (this._unlockId !== id || this.app.state.locked || !tab.url || !pickerOrigin(tab.url)) return;
        const current = (detailItemId?: string, verifying = false): boolean =>
            this._listSession === session &&
            this._unlockId === id &&
            !this.app.state.locked &&
            !this._items?.selecting &&
            (verifying || !this.classList.contains("dialog-open")) &&
            canAutofill(this.router.path, this.router.params, detailItemId);
        const session: ListSession = new ListSession(
            this.app,
            id,
            tab,
            field,
            (actions) => {
                if (this._listSession !== session || !this._items) return;
                // On return from setup, reveal the saved field once, only if
                // the fresh list already authorizes a fill for this exact code.
                const code = this._savedCode;
                if (actions && code) {
                    this._savedCode = undefined;
                    if (code.tabId === tab.id && code.url === tab.url && Date.now() < code.expires) {
                        for (const [item, row] of actions.rows) {
                            if (item.id !== code.itemId || item.updated.getTime() !== code.updated) continue;
                            const field = item.fields[code.index];
                            if (row.fields.has(field)) {
                                for (const other of actions.rows.values()) other.suggested = undefined;
                                row.suggested = field;
                            }
                        }
                    }
                }
                this._items.activeTabActions = actions;
                if (
                    actions?.additionalItems.length &&
                    !this._browsingAll &&
                    !this._matchingItems.length &&
                    this.router.path === "items" &&
                    !this.router.params.search
                )
                    this.router.go("items", { host: "true" }, true);
            },
            current,
            () => {
                if (this._listSession !== session || this._unlockId !== id || this.app.state.locked) return;
                if (field) void this._sidebar?.refresh();
                else if (this.router.params.host || isItemDetail(this.router.path)) this._connectList(id, tab);
            },
            field
                ? (role, detailItemId) => {
                      let active = true;
                      void this._checkSidebar().then((valid) => {
                          if (valid && active && current(detailItemId) && this.app.settings.extensionAutofillFromApp)
                              this._sidebar?.highlight(field.token, role);
                      });
                      return () => {
                          active = false;
                          this._sidebar?.highlight(field.token);
                      };
                  }
                : undefined
        );
        this._listSession = session;
    }

    private _startSidebar(id: string, preservePage = false) {
        this._stopSidebar();
        let previous: Tabs.Tab | undefined;
        const sidebar = (this._sidebar = new Sidebar(
            id,
            (tab, destination) => {
                if (this._unlockId !== id || this.app.state.locked) return;
                if (!destination && previous && previous.id === tab.id && previous.url === tab.url) return;
                const initial = !previous;
                previous = tab;
                const url = tab.url && /^https?:/.test(tab.url) ? new URL(tab.url).origin : undefined;
                this.app.state.context.browser = { url };
                if (!initial || !preservePage || destination) this._showMatches(destination);
                this.app.publish();
                void this._offerSetup(id, tab);
            },
            (tab, field) => {
                this._listSession?.close();
                if (field && tab) this._connectList(id, tab, field);
            },
            (token, focused) => this._listSession?.setPageFocus(token, focused)
        ));
        void sidebar.start();
    }

    private _isLocked = true;
    private _isLoggedIn = false;
    private _unlockId?: string;
    private _unlockEpoch = 0;
    private _lastActivitySent = 0;
    private _handoffToken = new URLSearchParams(window.location.search).get("handoff");
    private _handoffLoaded = false;
    private _handoffRunning = false;

    private readonly _verificationToken = new URLSearchParams(location.search).get("verify");
    private get _passkeyApprovalToken() {
        return new URLSearchParams(window.location.search).get(approvalPopupParam);
    }
    private _handoffStarting = false;

    private get _usesFirefoxHandoff() {
        return (
            process.env.PL_EXTENSION_BROWSER === "firefox" &&
            new URLSearchParams(window.location.search).get("biometric") !== "1"
        );
    }

    async _enableBiometricAuth(event: CustomEvent) {
        if (this._usesFirefoxHandoff) {
            await browser.tabs.create({ url: browser.runtime.getURL("popup.html?biometric=1&setupBiometric=1") });
            if (!isSidebar) window.close();
            return;
        }
        await super._enableBiometricAuth(event);
    }

    private async _startBiometricHandoff() {
        if (this._handoffStarting) return;
        this._handoffStarting = true;
        try {
            if (!this.app.state.rememberedMasterKey) {
                await this._enableBiometricAuth(new CustomEvent("enable-biometric-auth"));
                return;
            }
            const current = await browser.windows.getCurrent();
            const started = await browser.runtime.sendMessage({ type: "startBiometricHandoff", windowId: current.id });
            if (started) {
                if (!isSidebar) window.close();
            } else throw new Error($l("Biometric unlock is not available. Enable it in Settings > Security first."));
        } catch (error) {
            await alert(error.message || $l("Could not start biometric unlock."), {
                title: $l("Biometric Unlock"),
                type: "warning",
            });
        } finally {
            this._handoffStarting = false;
        }
    }

    private _beforeBiometricAuth = (event: Event) => {
        if (this._handoffToken) {
            event.preventDefault();
            if (this._handoffLoaded) void this._authenticateHandoff();
        } else if (this._usesFirefoxHandoff) {
            event.preventDefault();
            // Do not open a new window merely because the popup reset its form.
            if ((event as CustomEvent<{ userInitiated: boolean }>).detail?.userInitiated)
                void this._startBiometricHandoff();
        }
    };

    private _abortHandoff() {
        if (!this._handoffToken) return;
        // The background closes this page, so channel teardown is expected.
        void browser.runtime
            .sendMessage({ type: "abortBiometricHandoff", token: this._handoffToken })
            .then((reopened) => {
                if (!reopened) window.close();
            })
            .catch(() => window.close());
    }

    private async _authenticateHandoff() {
        if (!this._handoffToken || this._handoffRunning) return;
        this._handoffRunning = true;
        const epoch = this._unlockEpoch;
        try {
            if (!this.app.state.locked || !this.app.state.rememberedMasterKey) {
                throw new Error(
                    "Enable biometric unlock in Settings > Security first, then try again from the toolbar popup."
                );
            }
            const focused = await browser.runtime.sendMessage({
                type: "focusBiometricHandoff",
                token: this._handoffToken,
            });
            if (!focused) throw new Error("This unlock attempt expired or was canceled.");
            // The OS must see a focused document; a hidden/background WebAuthn
            // request is not a supported way around Firefox's popup lifecycle.
            if (!document.hasFocus()) {
                await new Promise<void>((resolve, reject) => {
                    const cleanup = () => window.removeEventListener("focus", onFocus);
                    const timer = window.setTimeout(() => {
                        cleanup();
                        reject(new Error("Focus this window and try again."));
                    }, 5000);
                    const onFocus = () => {
                        cleanup();
                        window.clearTimeout(timer);
                        resolve();
                    };
                    window.addEventListener("focus", onFocus);
                    if (document.hasFocus()) onFocus();
                });
            }
            const { token } = await authenticate({
                purpose: AuthPurpose.AccessKeyStore,
                type: getPlatformAuthType()!,
                authenticatorId: this.app.state.rememberedMasterKey.authenticatorId,
            });
            const valid = await browser.runtime.sendMessage({
                type: "validateBiometricHandoff",
                token: this._handoffToken,
            });
            if (!valid || epoch !== this._unlockEpoch) throw new Error("This unlock attempt expired or was canceled.");
            await this.app.unlockWithRememberedMasterKey(token);
        } catch {
            this._abortHandoff();
        } finally {
            this._handoffRunning = false;
        }
    }

    private _onSettingsChanged = (changes: Record<string, browser.Storage.StorageChange>, area: string) => {
        if (area !== "local" || location.search) return;
        const enabled = appAutofillChange(this.app.state, changes);
        if (enabled === undefined) return;
        this.app.settings.extensionAutofillFromApp = enabled;
        this._savedCode = undefined;
        this._listSession?.close();
        this.app.publish();
        if (this._sidebar) void this._sidebar.refresh();
        else if (!isSidebar) void this._offerLogin(true);
    };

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
        if (document.hasFocus()) this.style.removeProperty("--sensitive-field-visibility");
        return true;
    };

    private _concealSecrets = () => {
        this.style.setProperty("--sensitive-field-visibility", "hidden");
    };

    private _concealSidebar() {
        this._concealSecrets();
        this.style.setProperty("--totp-visibility", "hidden");
    }

    private _visibilityChanged = () => {
        if (isSidebar) {
            if (document.visibilityState === "hidden") {
                fieldHover.end();
                this._concealSidebar();
                this._stopSidebar();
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
        this.addEventListener("before-biometric-auth", this._beforeBiometricAuth);
        browser.runtime.onMessage.addListener(this._onMessage);
        browser.storage.onChanged.addListener(this._onSettingsChanged);
        document.addEventListener("click", this._activity);
        document.addEventListener("keydown", this._activity);
        document.addEventListener("visibilitychange", this._visibilityChanged);
        if (isSidebar) {
            fieldHover.validate = this._checkSidebar;
            this._concealSidebar();
            window.addEventListener("blur", this._concealSecrets);
            window.addEventListener("focus", this._checkSidebar);
        }
        super.connectedCallback();
    }

    disconnectedCallback() {
        this.removeEventListener("before-biometric-auth", this._beforeBiometricAuth);
        browser.runtime.onMessage.removeListener(this._onMessage);
        browser.storage.onChanged.removeListener(this._onSettingsChanged);
        document.removeEventListener("click", this._activity);
        document.removeEventListener("keydown", this._activity);
        document.removeEventListener("visibilitychange", this._visibilityChanged);
        if (isSidebar) {
            fieldHover.end();
            fieldHover.validate = undefined;
        }
        window.removeEventListener("focus", this._checkSidebar);
        window.removeEventListener("blur", this._concealSecrets);
        this._stopSidebar();
        super.disconnectedCallback();
    }

    private async _lockPopup() {
        this._startupUnlock.cancel();
        if (isSidebar) this._concealSidebar();
        fieldHover.end();
        this._stopSidebar();
        this._unlockEpoch++;
        this._unlockId = undefined;
        this._isLocked = true;
        Dialog.closeAll();
        await this.app.lock();
        if (this.app.state.loggedIn) {
            this.router.go("unlock");
        }
    }

    private get _matchingItems() {
        return this.app.state.context.browser?.url ? this.app.getItemsForUrl(this.app.state.context.browser.url) : [];
    }

    async load() {
        await restrictStorageAccess();
        const passkeyApprovalToken = this._passkeyApprovalToken;
        const verifyToken = this._verificationToken;
        // Firefox's separate authentication window requires an explicit click.
        if (this._usesFirefoxHandoff || verifyToken || (location.search && !passkeyApprovalToken))
            this._startupUnlock.cancel();
        if (passkeyApprovalToken || verifyToken) {
            // Read the snapshot without starting a second popup sync. If
            // needed, the existing unlock screen takes over before approval.
            await this.app.load(false);
            const spinner = document.querySelector<HTMLElement>(".spinner");
            if (spinner) spinner.style.display = "none";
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
            const update = (value: unknown) => {
                view.preferred = preferredView(value, this.app.settings.extensionInlineAction);
                this.app.publish();
            };
            update((await browser.storage.local.get(viewKey))[viewKey]);
            browser.storage.onChanged.addListener((changes, area) => {
                if (area === "local" && changes[viewKey]) update(changes[viewKey].newValue);
            });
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
                }
            }
        }

        this.app.state.context.browser = {};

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

        this.router.addEventListener("route-changed", () => {
            void this._saveRouterState();
            const path = this.router.path;
            if (isItemDetail(path)) this._listSession?.openDetail(path.slice("items/".length));
        });
        this.router.addEventListener("params-changed", () => this._saveRouterState());

        if (this._handoffToken) {
            this._handoffLoaded = true;
            void this._authenticateHandoff();
        } else if (new URLSearchParams(window.location.search).get("setupBiometric") === "1") {
            void this._enableBiometricAuth(new CustomEvent("enable-biometric-auth"));
        }

        if (!savedPasskeyId) void this._offerLogin(!!transferred);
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
            if (id !== this._unlockId || this.app.state.locked) return;
            if (route) {
                this.router.go(route.path, route.params, true);
                preservePage = true;
            }
        }
        if (preservePage) this._browsingAll = !this.router.params.host;
        if (isSidebar) {
            void this._checkSidebar();
            return this._startSidebar(id, preservePage);
        }
        const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
        if (!tab || this._unlockId !== id || this.app.state.locked) return;
        this.app.state.context.browser = {
            url: tab.url && /^https?:/.test(tab.url) ? new URL(tab.url).origin : undefined,
        };
        const destination =
            process.env.PL_EXTENSION_INLINE_PICKER === "1"
                ? ((await browser.runtime.sendMessage({ type: "popupDestination", tabId: tab.id, unlockId: id })) as
                      | SidebarNavigation
                      | undefined)
                : undefined;
        if (this._unlockId !== id || this.app.state.locked) return;
        if (!preservePage || destination) this._showMatches(destination ?? undefined);
        this.app.publish();
        this._connectList(id, tab);
        void this._offerSetup(id, tab);
    }

    private _savedCode?: {
        itemId: string;
        updated: number;
        index: number;
        tabId?: number;
        url?: string;
        expires: number;
    };
    private async _offerSetup(id: string, tab: Tabs.Tab) {
        const current = () =>
            this._unlockId === id &&
            !this.app.state.locked &&
            !this._items?.selecting &&
            !/\/(edit|new)$/.test(this.router.path);
        const saved = await offerSetup(this.app, tab, id, current);
        if (!saved) return;
        this._savedCode = { ...saved, tabId: tab.id, url: tab.url, expires: Date.now() + 5000 };
        this._showMatches("showSuggestions");
        if (isSidebar) void this._sidebar?.refresh();
        else this._connectList(id, tab);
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
        this._listSession?.rebind();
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
                ...(this._handoffToken ? { handoffToken: this._handoffToken } : {}),
            })) as UnlockResponse | null;
            if (epoch === this._unlockEpoch && unlockState) {
                this._unlockId = unlockState.id;
                passkeyApproval?.resume(unlockState.id);
                if (!passkeyApproval) void this._offerLogin();
                if (this._handoffToken) {
                    // Completion closes this very page. Its message channel
                    // may disappear before a reply; that is not an unlock failure.
                    void browser.runtime
                        .sendMessage({
                            type: "completeBiometricHandoff",
                            token: this._handoffToken,
                            unlockId: unlockState.id,
                        })
                        .then((completed) => {
                            if (!completed) this._abortHandoff();
                        })
                        .catch(() => {});
                }
            } else {
                await this._lockPopup();
                if (this._handoffToken) this._abortHandoff();
            }
        } catch (e) {
            await this._lockPopup();
            if (this._handoffToken) this._abortHandoff();
        }
    }

    _locked() {
        if (isSidebar) this._concealSidebar();
        fieldHover.end();
        this._stopSidebar();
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

customElements.define("pl-extension-app", ExtensionApp);
