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
    let opacity = 1,
        remaining = 100;
    for (let el: Element | null = input; el; el = parentNodeOf(el)) {
        // Bound slotted ancestry and reject clobbered form properties.
        if (--remaining < 0 || !(el instanceof Element)) return false;
        const style = getComputedStyle(el);
        opacity *= Number(style.opacity || 1);
        if (
            el.hasAttribute("inert") ||
            el.getAttribute("aria-hidden") === "true" ||
            el.hasAttribute("hidden") ||
            style.visibility !== "visible" ||
            style.display === "none" ||
            opacity < 0.5 ||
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

function safeForm(input: HTMLInputElement) {
    const form = input.form;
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
    // Named controls in a default GET submission would end up in the URL.
    const method = form.getAttribute("method")?.toLowerCase();
    if (
        !safe(form.getAttribute("action") || location.href) ||
        method === "get" ||
        (input.name && method !== "post" && method !== "dialog")
    )
        return false;
    const controls: HTMLFormControlsCollection = Object.getOwnPropertyDescriptor(
        HTMLFormElement.prototype,
        "elements"
    )!.get!.call(form);
    return (
        controls.length <= 200 &&
        Array.from(controls).every(
            (el) =>
                (!el.hasAttribute("formmethod") ||
                    ["post", "dialog"].includes(el.getAttribute("formmethod")!.toLowerCase())) &&
                (!el.hasAttribute("formaction") || safe(el.getAttribute("formaction") || location.href))
        )
    );
}

export function accepts(input: HTMLInputElement, role: Role) {
    if (
        !input.isConnected ||
        input.ownerDocument !== document ||
        input.matches(":disabled") ||
        input.readOnly ||
        !safeForm(input) ||
        !visible(input)
    )
        return false;
    const hints = (input.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
    if (hints.includes("new-password") || hints.some((token) => token.startsWith("cc-"))) return false;
    if (role === "password")
        return input.type === "password" && !hints.includes("one-time-code") && !hints.includes("username");
    if (role === "totp")
        return ["text", "tel", "number", "password"].includes(input.type) && !hints.includes("current-password");
    return (
        ["email", "text", "tel"].includes(input.type) &&
        !hints.includes("one-time-code") &&
        !hints.includes("current-password")
    );
}

export type Targets = Partial<Record<Role, HTMLInputElement>>;

export function prepare(targets: Targets, automatic = false) {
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
    const originalUsername = targets.username?.value;
    return (values: Values, passwordOnly = false): Outcome => {
        // A password-only choice for a pair still binds both original controls.
        // Leave the identifier alone and reject a switch while the popup is open.
        if (passwordOnly && (!automatic || !targets.username || !targets.password || values.username !== undefined))
            return "changed";
        const selected = passwordOnly ? fields.filter(({ role }) => role === "password") : fields;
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
        const sameGroup = () => {
            if (!automatic) return true;
            const current = detectLogin();
            return (
                current &&
                (!passwordOnly || targets.username!.value === originalUsername) &&
                fields.every((field) => current[field.role] === field.input && valid(field))
            );
        };
        if (!sameGroup() || !selected.every(ready)) return "changed";
        let written = false;
        for (const field of selected) {
            if (!sameGroup() || !ready(field)) return written ? "partial" : "changed";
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

function hints(input: HTMLInputElement) {
    return (input.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
}

function isHiddenTextField(input: HTMLInputElement) {
    return (
        input.type === "text" &&
        input.hidden &&
        !input.hasAttribute("autocomplete") &&
        getComputedStyle(input).display === "none"
    );
}

function classify(inputs: HTMLInputElement[]): Targets | undefined {
    if (!inputs.length || inputs.some((input) => hints(input).includes("new-password"))) return;
    let fields = inputs;
    if (inputs.length > 2) {
        // Ignore hidden anti-bot text boxes only alongside an explicit sign-in pair.
        // Recheck on every detection, including immediately before each write.
        fields = inputs.filter((input) => !isHiddenTextField(input));
        if (
            fields.length !== 2 ||
            !hints(fields[0]).includes("username") ||
            !hints(fields[1]).includes("current-password")
        )
            return;
    }
    const [first, second] = fields;
    const form = first.form;
    const intent = [
        form?.id,
        form?.getAttribute("action"),
        ...inputs.map((input) =>
            [
                input.name,
                input.id,
                input.getAttribute("aria-label"),
                input.placeholder,
                input.labels?.[0]?.textContent?.slice(0, 80),
            ].join(" ")
        ),
        form?.querySelector("button:not([type]),button[type=submit],input[type=submit]")?.textContent?.slice(0, 80),
    ].join(" ");
    if (
        /sign[ _-]?up|register|creat(e|ing) (an? )?account|reset|new[ _-]?pass|change[ _-]?pass|confirm[ _-]?pass|forgot|search|subscribe/i.test(
            intent
        )
    )
        return;
    if (second) {
        if (!second.value && accepts(first, "username") && accepts(second, "password"))
            return { username: first, password: second };
        return;
    }
    const tokens = hints(first);
    if (first.value) return;
    if (tokens.includes("one-time-code") && accepts(first, "totp")) return { totp: first };
    if (tokens.includes("current-password") && accepts(first, "password")) return { password: first };
    if (
        (tokens.includes("username") || (first.type === "email" && /sign[ _-]?in|log[ _-]?in/i.test(intent))) &&
        accepts(first, "username")
    )
        return { username: first };
    return;
}

// Scan only on demand. A new request sees the latest SPA view. Never resume
// a previous decision on newly mounted nodes, even if they look identical.
export function detectLogin(): Targets | undefined {
    const groups = new Map<Element, HTMLInputElement[]>();
    let budget = 5000,
        controls = 0;
    function collect(root: Document | ShadowRoot, depth: number): boolean {
        if (depth > 10) return false;
        const walker = document.createTreeWalker(root, 1);
        for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
            if (--budget < 0) return false;
            if (node.shadowRoot && !collect(node.shadowRoot, depth + 1)) return false;
            if (
                !(node instanceof HTMLInputElement) ||
                !["password", "text", "email", "tel", "number"].includes(node.type)
            )
                continue;
            if (++controls > 200) return false;
            const owner =
                node.form ||
                node.closest('[role="form"],[role="dialog"],fieldset') ||
                node.parentElement ||
                (root instanceof ShadowRoot ? root.host : null);
            if (!owner) continue;
            const group = groups.get(owner) || [];
            group.push(node);
            groups.set(owner, group);
        }
        return true;
    }
    if (!collect(document, 0)) return;
    let focus = document.activeElement;
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement;
    const matches: Targets[] = [];
    for (const group of groups.values()) {
        const match = classify(group);
        if (!match) continue;
        if (group.some((input) => input === focus)) return match;
        matches.push(match);
    }
    return matches.length === 1 ? matches[0] : undefined;
}
