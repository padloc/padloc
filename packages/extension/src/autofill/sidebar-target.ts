import { InputHighlight } from "./highlight";
import type { Runtime } from "webextension-polyfill";
import { detectLogin, isPostForm, prepare, Targets } from "./dom";
import { FieldFocus, LoginStep, Role, Values } from "./protocol";

export function loginStep(targets: Targets): LoginStep {
    if (targets.username && targets.password) return "login";
    if (targets.username) return targets.username.type === "email" ? "email" : "username";
    return targets.password ? "password" : "totp";
}

export function focusedRole(targets: Targets, field = activeField()) {
    return field && (Object.keys(targets) as Role[]).find((role) => targets[role] === field);
}

// A password focus cannot authorize a different destination.
export function allowsText(targets: Targets) {
    return (
        !!targets.username &&
        focusedRole(targets) === "username" &&
        loginStep(targets) !== "email" &&
        isPostForm(targets.username)
    );
}

function activeField() {
    let field = document.activeElement;
    while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
    return field instanceof HTMLInputElement ? field : undefined;
}

// Observe sign-in controls only while an unlocked sidebar is connected.
// Send roles and a random reference, never a selector or input value.
export class SidebarTarget {
    private stop?: () => void;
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
        if (!original.field && role !== "login") return this.highlight.clear();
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
            port.disconnect();
        };
        this.stop = stop;
        port.onDisconnect.addListener(stop);
        port.onMessage.addListener((message) => {
            if (!signal.aborted) this.preview(message);
        });
        const update = () => {
            timer = undefined;
            if (signal.aborted) return;
            const field = activeField();
            // With no anchor, detectLogin accepts exactly one recognized group.
            const targets = document.visibilityState === "visible" ? detectLogin(field) : undefined;
            const focused = targets && focusedRole(targets, field);
            const url = location.href;
            const write =
                targets &&
                (field ? focused : targets.username && targets.password) &&
                prepare(
                    targets,
                    true,
                    field,
                    () =>
                        !signal.aborted &&
                        field === activeField() &&
                        location.href === url &&
                        document.visibilityState === "visible"
                );
            if (!targets || !write) {
                this.current = undefined;
                port.postMessage(null);
                return;
            }
            const token = crypto.randomUUID();
            this.current = { token, field, url, targets, write, claimed: false };
            const focus: FieldFocus = { token, action: loginStep(targets) };
            if (focused) focus.focused = focused;
            if (allowsText(targets)) focus.allowText = true;
            port.postMessage(focus);
        };
        const schedule = (delay: number) => {
            this.highlight.clear();
            this.current = undefined;
            clearTimeout(timer);
            timer = window.setTimeout(update, delay);
        };
        // Sign-in dialogs can mount after the tab has finished loading. Ignore
        // unrelated mutations and coalesce updates while no input has focus.
        const hasInput = (node: Node) =>
            node instanceof Element && (node.matches("input") || !!node.querySelector("input"));
        const changes = new window.MutationObserver((records) => {
            if (timer !== undefined || document.visibilityState !== "visible" || activeField()) return;
            if (
                !records.some(
                    ({ addedNodes, removedNodes }) =>
                        Array.from(addedNodes).some(hasInput) || Array.from(removedNodes).some(hasInput)
                )
            )
                return;
            schedule(100);
        });
        changes.observe(document, { childList: true, subtree: true });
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
        if (!original.field) {
            const pair = detectLogin();
            if (!pair || pair.username !== original.targets.username || pair.password !== original.targets.password)
                return;
        }
        this.highlight.clear();
        original.claimed = true;
        return {
            targets: original.targets,
            write: (values: Values, only?: "username" | "password") =>
                !original.field && only ? "changed" : original.write(values, only),
            valid: () =>
                this.current === original && original.field === activeField() && original.url === location.href,
        };
    }
}
