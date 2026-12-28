import browser, { Runtime, Tabs } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import type { LoginAction } from "@padloc/core/src/autofill";
import type { ActiveTabActions } from "@padloc/app/src/elements/items-list";
import { translate as $l } from "@padloc/locale/src/translate";
import { html } from "lit";
import { alert } from "@padloc/app/src/lib/dialog";
import { openAutofillSignIn } from "../passkeys/dialog";
import type { VerificationDialog } from "../passkeys/verify";
import type { VerificationMessage } from "../passkeys/verification-protocol";
import { listActions } from "./list";
import { matchesItem } from "./options";
import { sidebarPort, FieldFocus, pickerPort, Suggestions, lifetime, Outcome, FocusCheck } from "./protocol";

// Bind one list to a single browser document. Releasing the list invalidates
// even a previously rendered button with an outstanding shared-vault refresh.
export class ListSession {
    private port: Runtime.Port;
    private timer?: number;
    private closed = false;
    private busy = false;
    private verification?: VerificationDialog;
    private chosenDetailItemId?: string;
    private shown = false;
    private previewing = false;
    private suggestions?: Suggestions;
    private pageFocused = true;

    setPageFocus(token: string, focused: boolean) {
        if (this.field?.token !== token || this.pageFocused === focused) return;
        this.pageFocused = focused;
        this.rebind();
    }

    // A popup probe can expire while browsing, or refer to the revision
    // before an edit. Refresh without redirecting away from the opened item.
    openDetail(itemId: string) {
        if (this.busy) return;
        if (this.closed) return this.refresh();
        const item = this.app.getItem(itemId)?.item;
        if (!item || !this.suggestions) return;
        const ref = this.suggestions.bindings.find((binding) => binding.itemId === itemId);
        if (ref ? ref.updated !== item.updated.getTime() : matchesItem(item, this.suggestions.origin)) this.refresh();
    }

    // Sync may replace decrypted item objects while a list is already open.
    // Rebind only the same item versions, without asking for another fill.
    rebind() {
        if (this.closed || !this.suggestions || this.app.state.locked) return;
        const suggestions = this.app.settings.extensionAutofillFromApp
            ? this.suggestions
            : { ...this.suggestions, bindings: this.suggestions.bindings.filter((ref) => ref.action === "passkey") };
        const actions = listActions(
            this.app,
            suggestions,
            this.choose,
            this.field ? this.highlight : this.popupHighlight,
            // The popup owns keyboard focus. Its probe can identify the last
            // active input for a fill, but only the sidebar observes live focus.
            !!this.field && this.pageFocused
        );
        this.shown = !!actions.rows.size;
        this.show(actions);
    }

    constructor(
        private app: App,
        unlockId: string,
        private tab: Tabs.Tab,
        private field: FieldFocus | undefined,
        private show: (actions?: ActiveTabActions) => void,
        private current: (detailItemId?: string, verifying?: boolean) => boolean,
        private refresh: () => void,
        private highlight?: (role: LoginAction, detailItemId?: string) => () => void
    ) {
        const port = (this.port = browser.runtime.connect({ name: field ? sidebarPort : pickerPort }));
        window.addEventListener("blur", this.lostFocus);
        port.onMessage.addListener(this.message);
        port.onDisconnect.addListener(() => {
            if (this.closed) return;
            this.close();
            if (this.shown && !this.busy) this.refresh();
        });
        port.postMessage({ unlockId, tabId: tab.id, windowId: tab.windowId, url: tab.url, field });
    }

    private message = async (message: unknown) => {
        const data = message as Suggestions | VerificationMessage | FocusCheck | { result: Outcome };
        if (this.closed) return;
        const tab = this.tab;
        if ("verification" in data) {
            if (!this.busy || !tab.url || data.verification.origin !== new URL(tab.url).origin) return this.close();
            if (!this.verification) {
                if (!this.current(this.chosenDetailItemId)) return this.close();
                this.verification = openAutofillSignIn(() => {
                    if (this.closed) return;
                    this.close();
                    this.refresh();
                });
            }
            void this.verification.present(this.port, data.verification);
            return;
        }
        if ("focusToken" in data) {
            if (this.field) return;
            const [current] = await browser.tabs.query({ active: true, currentWindow: true });
            if (this.closed) return;
            const focused =
                this.busy &&
                this.current(this.chosenDetailItemId, this.verification?.open) &&
                current?.id === tab.id &&
                current?.windowId === tab.windowId &&
                current?.url === tab.url &&
                browser.extension.getViews({ type: "popup" }).includes(window) &&
                document.visibilityState === "visible" &&
                document.hasFocus();
            this.port.postMessage({ focusToken: data.focusToken, focused });
            return;
        }
        if ("result" in data) {
            this.close();
            if (data.result === "filled") {
                if (!this.field) window.close();
                else this.refresh();
            } else {
                await alert(
                    data.result === "partial"
                        ? $l("Only part of the form was filled. Check the page before continuing.")
                        : $l("The page changed or the request expired. Reopen Padloc to try again."),
                    { type: "warning" }
                );
                this.refresh();
            }
            return;
        }
        if (!tab.url || data.origin !== new URL(tab.url).origin || (this.field && this.field.action !== data.action))
            return this.close();
        this.suggestions = data;
        this.rebind();
        if (!this.field && this.shown) {
            // A new probe is independent of the previous choice. Never replay a click.
            this.timer = window.setTimeout(() => {
                if (this.closed || this.busy) return;
                this.close();
                this.refresh();
            }, lifetime);
        }
    };

    private popupHighlight = (role: LoginAction, detailItemId?: string) => {
        if (
            !this.closed &&
            !this.busy &&
            this.current(detailItemId) &&
            this.app.settings.extensionAutofillFromApp &&
            document.hasFocus() &&
            document.visibilityState === "visible"
        ) {
            this.previewing = true;
            this.port.postMessage({ preview: role });
        }
        return this.clearPreview;
    };

    private clearPreview = () => {
        if (!this.previewing || this.closed) return;
        this.previewing = false;
        this.port.postMessage({ preview: null });
    };

    private choose = async (event: MouseEvent | KeyboardEvent, id: string, detailItemId?: string) => {
        if (
            !event.isTrusted ||
            this.busy ||
            this.closed ||
            (!this.app.settings.extensionAutofillFromApp &&
                !this.suggestions?.bindings.some((binding) => binding.id === id && binding.action === "passkey")) ||
            !this.current(detailItemId) ||
            !document.hasFocus() ||
            document.visibilityState !== "visible"
        )
            return;
        this.clearPreview();
        this.busy = true;
        this.chosenDetailItemId = detailItemId;
        const binding = this.suggestions?.bindings.find((ref) => ref.id === id);
        if (binding?.confirmOrigin && this.suggestions) {
            const item = this.app.getItem(binding.itemId)?.item;
            if (!item) return this.close();
            const choice = await alert(
                html`
                    <div>${$l("This page embeds a sign-in form from another origin.")}</div>
                    <div class="vertically-margined">
                        <bdi>${this.suggestions.origin}</bdi> → <strong><bdi>${binding.confirmOrigin}</bdi></strong>
                    </div>
                    <div>${$l("Allow this form to receive data from the following item?")}</div>
                    <div class="semibold vertically-margined"><bdi>${item.name}</bdi></div>
                    <div class="small subtle">
                        ${$l(
                            "Always Allow lets you fill usernames, passwords and codes from this item on this pair of sites in this browser."
                        )}
                    </div>
                `,
                {
                    type: "warning",
                    title: $l("Allow embedded sign-in?"),
                    options: [$l("Allow Once"), $l("Always Allow"), $l("Cancel")],
                    cancelIndex: 2,
                    hideOnDocumentVisibilityChange: true,
                }
            );
            if (this.closed) return;
            if (
                (choice !== 0 && choice !== 1) ||
                !this.current(detailItemId, true) ||
                !document.hasFocus() ||
                document.visibilityState !== "visible"
            ) {
                this.close();
                this.refresh();
                return;
            }
            this.port.postMessage({ id, approval: choice === 0 ? "once" : "always" });
        } else this.port.postMessage(id);
    };

    private lostFocus = () => {
        this.clearPreview();
        if (this.busy && !this.verification) this.close();
    };

    close() {
        if (this.closed) return;
        this.closed = true;
        this.verification?.dismiss();
        this.verification = undefined;
        this.suggestions = undefined;
        clearTimeout(this.timer);
        window.removeEventListener("blur", this.lostFocus);
        this.port.disconnect();
        this.show();
    }
}
