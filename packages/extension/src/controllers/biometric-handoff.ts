import type { ReactiveController, ReactiveControllerHost } from "lit";
import browser from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import { authenticate, getPlatformAuthType } from "@padloc/core/src/platform";
import { AuthPurpose } from "@padloc/core/src/auth";
import { translate as $l } from "@padloc/locale/src/translate";
import { alert } from "@padloc/app/src/lib/dialog";
import { isSidebar } from "../lib/sidebar";

type Host = ReactiveControllerHost & HTMLElement & { readonly app: App };

// Firefox dismisses the toolbar popup when WebAuthn takes focus. The worker
// binds a short-lived helper window to the initiating window and account.
export class BiometricHandoffController implements ReactiveController {
    private readonly params = new URLSearchParams(location.search);
    readonly token = this.params.get("handoff");
    readonly requiresHandoff = process.env.PL_EXTENSION_BROWSER === "firefox" && this.params.get("biometric") !== "1";

    private loaded = false;
    private running = false;
    private starting = false;
    private aborted = false;
    private cancelFocus?: () => void;

    constructor(private readonly host: Host, private readonly unlockEpoch: () => number) {
        host.addController(this);
    }

    hostConnected() {
        this.host.addEventListener("before-biometric-auth", this.beforeAuth);
    }

    hostDisconnected() {
        this.host.removeEventListener("before-biometric-auth", this.beforeAuth);
        if (this.running) this.abort();
    }

    ready() {
        if (!this.host.isConnected) return;
        this.loaded = true;
        if (this.token) void this.authenticate();
        else if (this.params.get("setupBiometric") === "1")
            this.host.dispatchEvent(new CustomEvent("enable-biometric-auth"));
    }

    async openSetup() {
        await browser.tabs.create({ url: browser.runtime.getURL("popup.html?biometric=1&setupBiometric=1") });
        if (!isSidebar) window.close();
    }

    private beforeAuth = (event: Event) => {
        if (this.token) {
            event.preventDefault();
            if (this.loaded) void this.authenticate();
        } else if (this.requiresHandoff) {
            event.preventDefault();
            // A form reset or automatic unlock must never open the helper.
            if ((event as CustomEvent<{ userInitiated: boolean }>).detail?.userInitiated) void this.start();
        }
    };

    private async start() {
        if (this.starting) return;
        this.starting = true;
        try {
            if (!this.host.app.state.rememberedMasterKey) {
                await this.openSetup();
                return;
            }
            const current = await browser.windows.getCurrent();
            if (!this.host.isConnected) return;
            const started = await browser.runtime.sendMessage({ type: "startBiometricHandoff", windowId: current.id });
            if (!started)
                throw new Error($l("Biometric unlock is not available. Enable it in Settings > Security first."));
            if (!isSidebar) window.close();
        } catch (error) {
            await alert(error.message || $l("Could not start biometric unlock."), {
                title: $l("Biometric Unlock"),
                type: "warning",
            });
        } finally {
            this.starting = false;
        }
    }

    private waitForFocus() {
        if (document.hasFocus()) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
            const finish = (focused: boolean) => {
                window.removeEventListener("focus", onFocus);
                window.clearTimeout(timer);
                this.cancelFocus = undefined;
                resolve(focused);
            };
            const onFocus = () => finish(document.hasFocus());
            const timer = window.setTimeout(() => finish(false), 5000);
            this.cancelFocus = () => finish(false);
            window.addEventListener("focus", onFocus);
            if (document.hasFocus()) onFocus();
        });
    }

    private async authenticate() {
        if (!this.token || this.running || this.aborted) return;
        this.running = true;
        const { app } = this.host;
        const epoch = this.unlockEpoch();
        const remembered = app.state.rememberedMasterKey;
        const current = () =>
            this.host.isConnected &&
            !this.aborted &&
            epoch === this.unlockEpoch() &&
            app.state.locked &&
            app.state.rememberedMasterKey === remembered;
        try {
            if (!remembered || !current()) return this.abort();
            const focused = await browser.runtime.sendMessage({ type: "focusBiometricHandoff", token: this.token });
            // The OS must see a focused document before prompting for WebAuthn.
            if (!focused || !current() || !(await this.waitForFocus()) || !current()) return this.abort();
            const { token } = await authenticate({
                purpose: AuthPurpose.AccessKeyStore,
                type: getPlatformAuthType()!,
                authenticatorId: remembered.authenticatorId,
            });
            if (!current()) return this.abort();
            const valid = await browser.runtime.sendMessage({ type: "validateBiometricHandoff", token: this.token });
            if (!valid || !current()) return this.abort();
            await app.unlockWithRememberedMasterKey(token);
        } catch {
            this.abort();
        } finally {
            this.running = false;
        }
    }

    complete(unlockId: string) {
        if (!this.token || this.aborted) return;
        // The worker closes the helper, so the reply channel may disappear.
        void browser.runtime
            .sendMessage({ type: "completeBiometricHandoff", token: this.token, unlockId })
            .then((completed) => {
                if (!completed) this.abort();
            })
            .catch(() => {});
    }

    abort() {
        if (!this.token || this.aborted) return;
        this.aborted = true;
        this.cancelFocus?.();
        void browser.runtime
            .sendMessage({ type: "abortBiometricHandoff", token: this.token })
            .then((reopened) => {
                if (!reopened) window.close();
            })
            .catch(() => window.close());
    }
}
