import type { Role, Values, Outcome } from "./protocol";

function parentNodeOf(el: Element) {
    const root = el.getRootNode();
    return el.assignedSlot || el.parentElement || (root instanceof ShadowRoot ? root.host : null);
}

function visible(input: HTMLInputElement) {
    const rect = input.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (rect.width < 12 || rect.height < 12 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    for (let el: Element | null = input; el; el = parentNodeOf(el)) {
        const style = getComputedStyle(el);
        if (
            el.hasAttribute("inert") ||
            el.getAttribute("aria-hidden") === "true" ||
            el.hasAttribute("hidden") ||
            style.visibility !== "visible" ||
            style.display === "none" ||
            (style.opacity && Number(style.opacity) < 0.5) ||
            (style.filter && style.filter !== "none")
        )
            return false;
    }
    let el: Element = input;
    for (;;) {
        const root = el.getRootNode() as Document | ShadowRoot;
        if (root.elementFromPoint?.(x, y) !== el) return false;
        if (!(root instanceof ShadowRoot)) return root === document;
        el = root.host;
    }
}

function safeForm(form: HTMLFormElement | null) {
    if (!form) return true;
    const safe = (action: string) => {
        try {
            const url = new URL(action, document.baseURI);
            return url.protocol === "https:" && url.origin === location.origin && !url.username && !url.password;
        } catch {
            return false;
        }
    };
    // Avoid named controls shadowing the form's action and elements properties.
    if (!safe(form.getAttribute("action") || location.href)) return false;
    const controls: HTMLFormControlsCollection = Object.getOwnPropertyDescriptor(
        HTMLFormElement.prototype,
        "elements"
    )!.get!.call(form);
    return (
        controls.length <= 200 &&
        Array.from(controls).every(
            (el) => !el.hasAttribute("formaction") || safe(el.getAttribute("formaction") || location.href)
        )
    );
}

export function accepts(input: HTMLInputElement, role: Role) {
    if (
        !input.isConnected ||
        input.ownerDocument !== document ||
        input.matches(":disabled") ||
        input.readOnly ||
        !safeForm(input.form) ||
        !visible(input)
    )
        return false;
    const hints = (input.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
    if (hints.includes("new-password")) return false;
    if (role === "password") return input.type === "password" && !hints.includes("one-time-code");
    if (role === "totp")
        return ["text", "tel", "number", "password"].includes(input.type) && !hints.includes("current-password");
    return ["email", "text", "tel"].includes(input.type) && !hints.includes("one-time-code");
}

export type Targets = Partial<Record<Role, HTMLInputElement>>;

export function prepare(targets: Targets) {
    const fields = (Object.keys(targets) as Role[]).map((role) => {
        const input = targets[role]!;
        return {
            role,
            input,
            form: input.form,
            type: input.type,
            name: input.name,
            hint: input.getAttribute("autocomplete"),
        };
    });
    const valid = ({ input, role, form, type, name, hint }: (typeof fields)[number]) =>
        input.form === form &&
        input.type === type &&
        input.name === name &&
        input.getAttribute("autocomplete") === hint &&
        accepts(input, role);
    if (!fields.length || !fields.every(valid)) return;
    return (values: Values): Outcome => {
        const ready = (field: (typeof fields)[number]) => {
            const { role, input } = field;
            const value = values[role];
            return (
                value &&
                valid(field) &&
                (!input.value || (role === "username" && input.value === value)) &&
                (input.maxLength < 0 || value.length <= input.maxLength)
            );
        };
        if (!fields.every(ready)) return "changed";
        let written = false;
        for (const field of fields) {
            if (!ready(field)) return written ? "partial" : "changed";
            const { input, role } = field;
            if (input.value) continue;
            const value = values[role]!;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            written = true;
            input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            if (!input.isConnected || input.value !== value) return "partial";
        }
        return written ? "filled" : "changed";
    };
}

export function detectLogin(): Targets | undefined {
    const groups = new Map<HTMLFormElement, HTMLInputElement[]>();
    const inputs = document.querySelectorAll("input");
    if (inputs.length > 200) return;
    for (const input of Array.from(inputs)) {
        if (!input.form || !["password", "email", "text", "tel"].includes(input.type)) continue;
        const group = groups.get(input.form) || [];
        group.push(input);
        groups.set(input.form, group);
    }
    const matches: Targets[] = [];
    for (const group of groups.values()) {
        if (group.length !== 2) continue;
        const [username, password] = group;
        if (!password.value && accepts(username, "username") && accepts(password, "password"))
            matches.push({ username, password });
    }
    return matches.length === 1 ? matches[0] : undefined;
}
