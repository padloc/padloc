import { fillKey, FillKey } from "./keys";
import { prepare } from "./write";
import { detectLogin, sameTargets, Targets, visible } from "./dom";
import type { Outcome, Values } from "./protocol";

export type ShortcutAction = "username" | "password" | "login";

export function shortcutAction(targets: Targets, field: HTMLInputElement, full: boolean): ShortcutAction | undefined {
    if (field.value || (targets.username !== field && targets.password !== field)) return;
    if (full)
        return targets.username && targets.password && !targets.username.value && !targets.password.value
            ? "login"
            : undefined;
    return field === targets.username ? "username" : "password";
}

// Advance only within this sign-in step. Never synthesize Tab, click a
// button, or follow a rewritten form to a new destination.
function nextControl(targets: Targets, field: HTMLInputElement) {
    if (field === targets.username && targets.password) return targets.password;
    const submits = field.form?.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        'button:not([type]),button[type="submit"],input[type="submit"]'
    );
    if (submits?.length === 1 && submits[0].form === field.form) return submits[0];
}

export function advanceAfterFill(targets: Targets, field: HTMLInputElement) {
    const next = nextControl(targets, field);
    return () => {
        if (
            next &&
            sameTargets(targets, detectLogin(field)) &&
            nextControl(targets, field) === next &&
            next.tabIndex >= 0 &&
            !next.matches(":disabled") &&
            visible(next)
        )
            next.focus({ preventScroll: true });
    };
}

export function matchesShortcut(
    targets: Targets,
    action: ShortcutAction,
    values: Values,
    only?: "username" | "password"
) {
    const expected = action === "login" ? ["username", "password"] : [action];
    return (
        !!values &&
        Object.keys(values).length === expected.length &&
        expected.every((key) => Object.prototype.hasOwnProperty.call(values, key)) &&
        only === (targets.username && targets.password && action !== "login" ? action : undefined)
    );
}

type Request = (token: string, action: ShortcutAction) => Promise<unknown>;

export class ShortcutTarget {
    private pending?: {
        token: string;
        cancel: () => void;
        claimed: boolean;
        claim: () =>
            | { targets: Targets; write: (values: Values, only?: "username" | "password") => Outcome }
            | undefined;
    };
    private handled = false;

    suppressRepeats() {
        this.handled = true;
        this.pending?.cancel();
    }

    keydown(
        event: KeyboardEvent,
        request: Request | undefined,
        choose: (field: HTMLInputElement) => void,
        picker?: (field: HTMLInputElement, key: FillKey) => void
    ) {
        if (!event.isTrusted || event.key !== "Enter" || event.isComposing || !event.cancelable) return;
        // A held Enter can repeat on the submit button after focus advances,
        // even if Alt has already been released or the icon is now hidden.
        if (event.repeat) {
            if (this.handled) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            return;
        }
        this.handled = false;
        const key = fillKey(event);
        if (!key || (!request && !picker)) return;
        const field = event.composedPath()[0];
        if (
            !(field instanceof HTMLInputElement) ||
            !field.matches(":focus") ||
            !document.hasFocus() ||
            document.visibilityState !== "visible"
        )
            return;
        const targets = detectLogin(field);
        if (!targets || (targets.username !== field && targets.password !== field)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.suppressRepeats();
        if (picker) return picker(field, key);
        if (!request) return;
        const full = key === "login";
        const action = shortcutAction(targets, field, full);
        if (!action) return;
        const token = crypto.randomUUID();
        const url = location.href;
        const until = Date.now() + 3000;
        const events = new AbortController();
        const cancel = () => {
            events.abort();
            window.clearTimeout(timer);
            if (this.pending?.token === token) this.pending = undefined;
        };
        const timer = window.setTimeout(cancel, 3000);
        const valid = () =>
            !events.signal.aborted &&
            Date.now() < until &&
            location.href === url &&
            document.visibilityState === "visible" &&
            document.hasFocus() &&
            field.matches(":focus");
        const write = prepare(targets, true, field, valid);
        if (!write) return cancel();
        const advance = action !== "login" ? advanceAfterFill(targets, field) : undefined;
        for (const name of ["pagehide", "visibilitychange", "blur", "pointerdown", "keydown"]) {
            window.addEventListener(name, cancel, { capture: true, signal: events.signal });
        }
        // Capture the exact controls and their values before any async lookup.
        // A fresh worker probe can redeem the random reference just once.
        this.pending = {
            token,
            claimed: false,
            cancel,
            claim: () => {
                if (
                    !valid() ||
                    !sameTargets(targets, detectLogin(field)) ||
                    shortcutAction(targets, field, full) !== action
                )
                    return;
                return {
                    targets,
                    write: (values, only) => {
                        if (!valid() || !matchesShortcut(targets, action, values, only)) return "changed";
                        const result = write(values, only);
                        if (result === "filled" && valid()) advance?.();
                        return result;
                    },
                };
            },
        };
        void request(token, action)
            .then((result) => {
                if (result === "choose" && valid() && sameTargets(targets, detectLogin(field))) choose(field);
            })
            .catch(() => {})
            .finally(cancel);
    }

    claim(token: string) {
        const pending = this.pending;
        if (!pending || pending.claimed || pending.token !== token) return;
        pending.claimed = true;
        return pending.claim();
    }
}
