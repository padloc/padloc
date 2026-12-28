import type { AssertionRequest } from "../passkeys/protocol";
import { InputHighlight } from "./highlight";
import type { Runtime } from "webextension-polyfill";
import {
    containsInput,
    detectLogin,
    loginAttributes,
    onLoginAnimationEnd,
    prepare,
    resolveLogin,
    sameTargets,
    supportsPasskeyAutofill,
    Targets,
} from "./dom";
import { readIdentifier, isPostForm } from "./login-observation";
import { FieldFocus, LoginStep, Role, SidebarDestination } from "./protocol";

export function loginStep(targets: Targets): LoginStep {
    if (targets.username && targets.password) return "login";
    if (targets.username) return readIdentifier(targets.username).emailOnly ? "email" : "username";
    return targets.password ? "password" : "totp";
}

export function focusedRole(targets: Targets, field = activeField()) {
    return field && (Object.keys(targets) as Role[]).find((role) => targets[role] === field);
}

// A password focus cannot authorize a different destination.
export function allowsText(targets: Targets) {
    if (location.protocol !== "https:" || !targets.username || focusedRole(targets) !== "username") return false;
    if (!targets.password) {
        const { account, emailOnly } = readIdentifier(targets.username);
        if (!account || emailOnly) return false;
    }
    return isPostForm(targets.username);
}

function activeField() {
    let field = document.activeElement;
    while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
    return field instanceof HTMLInputElement ? field : undefined;
}

// Observe sign-in controls only while an unlocked sidebar is connected.
// Send roles, an opaque reference and eligible public WebAuthn options only.
export class SidebarTarget {
    private request?: AssertionRequest;
    private refreshRequest?: () => void;

    setRequest(request?: AssertionRequest) {
        this.request = request;
        this.refreshRequest?.();
    }

    private stop?: () => void;
    private pendingFocus?: () => void;
    private navigate?: (destination: SidebarDestination) => void;

    showSuggestions() {
        this.navigate?.("showSuggestions");
    }

    get connected() {
        return !!this.stop;
    }

    // Only the unlocked sidebar connects. A popup, lock screen or later unlock
    // must not redirect keyboard input back into the page.
    restoreAfterOpen(
        field: HTMLInputElement,
        targets: Targets,
        opened: Promise<unknown>,
        destination: SidebarDestination = "showSuggestions"
    ) {
        const url = location.href;
        const events = new AbortController();
        const cancel = () => {
            events.abort();
            window.clearTimeout(timeout);
            if (this.pendingFocus === restore) this.pendingFocus = undefined;
        };
        const timeout = window.setTimeout(cancel, destination === "showSuggestions" ? 1000 : 5000);
        const restore = () => {
            if (events.signal.aborted) return;
            cancel();
            const unchanged = () =>
                document.visibilityState === "visible" &&
                location.href === url &&
                activeField() === field &&
                sameTargets(targets, detectLogin(field));
            if (!this.navigate || !unchanged()) return;
            // Navigate only for a successful, explicit launcher click. Ordinary
            // focus updates must leave other views in the sidebar alone.
            this.navigate(destination);
            if (destination !== "showSuggestions" || document.hasFocus()) return;
            // Chrome can keep the input active while moving keyboard focus into
            // the panel. Request focus once, without reactivating a tab or window.
            window.focus();
            if (unchanged()) field.focus({ preventScroll: true });
        };
        for (const name of ["pointerdown", "keydown", "pagehide", "visibilitychange"]) {
            window.addEventListener(name, cancel, { capture: true, signal: events.signal });
        }
        opened.then((result) => {
            if (result !== "sidebar" || events.signal.aborted) return cancel();
            if (this.stop) window.requestAnimationFrame(restore);
            else this.pendingFocus = restore;
        }, cancel);
    }
    private highlight = new InputHighlight();
    private current?: {
        token: string;
        field?: HTMLInputElement;
        url: string;
        targets: Targets;
        claimed: boolean;
        write: NonNullable<ReturnType<typeof prepare>>;
    };

    private preview(message: unknown) {
        const original = this.current;
        if (
            !original ||
            !message ||
            typeof message !== "object" ||
            !("token" in message) ||
            message.token !== original.token
        )
            return;
        if (original.claimed || original.field !== activeField() || original.url !== location.href)
            return this.highlight.clear();
        const role = "role" in message ? message.role : undefined;
        this.highlight.show(original.targets, role, original.field);
    }

    watch(port: Runtime.Port) {
        this.stop?.();
        const events = new AbortController();
        const { signal } = events;
        let timer: number | undefined;
        const stop = () => {
            if (signal.aborted) return;
            this.highlight.clear();
            events.abort();
            changes.disconnect();
            clearTimeout(timer);
            this.current = undefined;
            this.stop = undefined;
            this.refreshRequest = undefined;
            this.navigate = undefined;
            port.disconnect();
        };
        this.stop = stop;
        this.navigate = (type) => port.postMessage({ type });
        this.pendingFocus?.();
        port.onDisconnect.addListener(stop);
        port.onMessage.addListener((message) => {
            if (!signal.aborted) this.preview(message);
        });
        // Browser UI focus only changes the visual suggestion. Replacing the
        // token on blur would cancel a click between pointerdown and click.
        const pageFocus = () => {
            const current = this.current;
            if (current?.field)
                port.postMessage({
                    token: current.token,
                    pageFocused: document.hasFocus() && current.field === activeField(),
                });
        };
        window.addEventListener("blur", pageFocus, { signal });
        window.addEventListener("focus", pageFocus, { signal });
        const update = () => {
            timer = undefined;
            if (signal.aborted) return;
            const field = activeField();
            const result = document.visibilityState === "visible" ? resolveLogin(field) : undefined;
            const match = result && "targets" in result ? result : undefined;
            const focused = match && focusedRole(match.targets, field);
            const url = location.href;
            const write =
                match &&
                (!field || focused) &&
                prepare(
                    match.targets,
                    true,
                    field,
                    () =>
                        !signal.aborted &&
                        field === activeField() &&
                        location.href === url &&
                        document.visibilityState === "visible"
                );
            if (!match || !write) {
                this.current = undefined;
                port.postMessage(null);
                return;
            }
            const { targets, step } = match;
            const token = crypto.randomUUID();
            this.current = { token, field, url, targets, write, claimed: false };
            const focus: FieldFocus = { token, action: step };
            if (focused) focus.focused = focused;
            if (allowsText(targets)) focus.allowText = true;
            const user = targets.username;
            if (this.request && user && supportsPasskeyAutofill(user)) focus.request = this.request;
            port.postMessage(focus);
            if (focused && !document.hasFocus()) pageFocus();
        };
        const schedule = (delay: number) => {
            this.highlight.clear();
            this.current = undefined;
            clearTimeout(timer);
            timer = window.setTimeout(update, delay);
        };
        // Revoke the old token immediately, including when a site replaces a
        // request with one that happens to contain the same challenge.
        this.refreshRequest = () => schedule(20);
        // A step can appear without moving focus or inserting new inputs.
        // Keep the token stable across unrelated style changes.
        const recheck = () => {
            if (timer !== undefined || document.visibilityState !== "visible") return;
            timer = window.setTimeout(() => {
                timer = undefined;
                if (signal.aborted) return;
                const current = this.current;
                if (
                    current &&
                    current.field === activeField() &&
                    current.url === location.href &&
                    current.write.unchanged()
                )
                    return;
                this.highlight.clear();
                update();
            }, 100);
        };
        onLoginAnimationEnd(recheck, signal);
        const changes = new window.MutationObserver((records) => {
            if (timer !== undefined) return;
            if (
                records.some(({ type, target, addedNodes, removedNodes }) =>
                    type === "attributes"
                        ? containsInput(target)
                        : Array.from(addedNodes).some(containsInput) || Array.from(removedNodes).some(containsInput)
                )
            )
                recheck();
        });
        changes.observe(document, { childList: true, subtree: true, attributeFilter: loginAttributes });
        const refresh = (event: Event) => {
            // Moving focus to the browser UI leaves the same input active in
            // the document. Allow the focus transition to settle first.
            if (event.type === "focusout" && !document.hasFocus()) {
                const previous = event.composedPath()[0];
                queueMicrotask(() => {
                    if (!signal.aborted && previous !== activeField() && timer === undefined) schedule(20);
                });
                return;
            }
            schedule(event.type === "input" ? 150 : 20);
        };
        for (const name of ["focusin", "focusout", "input", "visibilitychange"]) {
            document.addEventListener(name, refresh, { capture: true, signal });
        }
        window.addEventListener("pagehide", stop, { signal });
        update();
    }

    claim(token: string) {
        const original = this.current;
        if (
            !original ||
            original.claimed ||
            original.token !== token ||
            original.field !== activeField() ||
            original.url !== location.href
        )
            return;
        if (!original.field && !sameTargets(original.targets, detectLogin())) return;
        this.highlight.clear();
        original.claimed = true;
        return {
            targets: original.targets,
            write: original.write,
            valid: () =>
                this.current === original && original.field === activeField() && original.url === location.href,
        };
    }
}
