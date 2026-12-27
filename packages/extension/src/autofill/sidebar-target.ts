import { InputHighlight } from "./highlight";
import type { Runtime } from "webextension-polyfill";
import { detectLogin, isPostForm, prepare, Targets } from "./dom";
import { FieldFocus, LoginStep, Role } from "./protocol";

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

// Only observe focus while an unlocked sidebar is connected to this document.
// Send a field type and a random reference, never a selector or input value.
export class SidebarTarget {
    private stop?: () => void;
    private highlight = new InputHighlight();
    private current?: {
        token: string;
        field: HTMLInputElement;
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
        this.highlight.show(original.targets, "role" in message ? message.role : undefined, original.field);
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
            if (signal.aborted) return;
            const field = activeField();
            const targets = field && document.visibilityState === "visible" ? detectLogin(field) : undefined;
            const focused = targets && focusedRole(targets, field);
            const url = location.href;
            const write =
                targets &&
                focused &&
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
            if (!field || !targets || !write || !focused) {
                this.current = undefined;
                port.postMessage(null);
                return;
            }
            const token = crypto.randomUUID();
            this.current = { token, field, url, targets, write, claimed: false };
            const focus: FieldFocus = { token, action: loginStep(targets), focused };
            if (allowsText(targets)) focus.allowText = true;
            port.postMessage(focus);
        };
        const refresh = (event: Event) => {
            // Moving focus to the browser UI leaves the same input active in
            // the document. Allow the focus transition to settle first.
            if (event.type === "focusout" && !document.hasFocus()) return;
            this.highlight.clear();
            this.current = undefined;
            clearTimeout(timer);
            timer = window.setTimeout(update, event.type === "input" ? 150 : 20);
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
