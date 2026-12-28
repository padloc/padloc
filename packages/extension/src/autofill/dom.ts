import { passkeyDemoOrigin } from "../passkeys/protocol";
import { isLoginEmail, Role, Values, Outcome } from "./protocol";

export function supportsPasskeyAutofill(input: HTMLInputElement) {
    return /(?:^|\s)webauthn\s*$/i.test(input.getAttribute("autocomplete") || "");
}

function parentNodeOf(el: Element) {
    const root = el.getRootNode();
    return el.assignedSlot || el.parentElement || (root instanceof ShadowRoot ? root.host : null);
}

export function visible(input: HTMLElement | SVGSVGElement) {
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
        const hit = root.elementFromPoint?.(x, y);
        if (
            hit !== el &&
            !(
                el === input &&
                (input.localName === "button" || input.localName === "svg" || input.localName === "a") &&
                hit &&
                input.contains(hit)
            )
        )
            return false;
        if (!(root instanceof ShadowRoot)) return root === document;
        el = root.host;
    }
}

// Ignore a password helper only beside an explicitly marked account identifier.
function isAccountIdentifier(input: HTMLInputElement) {
    if (input.multiple || (input.type !== "email" && input.type !== "text")) return false;
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    return (
        /^(?:section-\S+\s+)?username(?:\s+webauthn)?$/i.test(hint) ||
        (input.type === "text" && input.name === "username" && hint === "email" && isPostForm(input)) ||
        (input.type === "email" && input.name === "username" && /^(?:section-\S+\s+)?email\s+webauthn$/i.test(hint))
    );
}

// Never target the helper. Recheck its state when the user chooses a fill.
function isPasswordHelper(el: Element) {
    if (!(el instanceof HTMLInputElement) || el.type !== "password" || el.value || !el.parentElement) return false;
    const hint = el.getAttribute("autocomplete");
    if (hint === "off" && !el.name && !el.id && getComputedStyle(el).display === "none") return true;
    if (hint !== null && hint !== "current-password") return false;
    const inputStyle = getComputedStyle(el);
    if (inputStyle.display === "none") return true;
    if (!hint || ["fixed", "absolute"].includes(inputStyle.position)) return false;
    // A later step can be mounted inside a collapsed, invisible section.
    // Visibility alone isn't sufficient to ignore a password input.
    if (inputStyle.visibility === "hidden") {
        let parent: Element | null = el.parentElement;
        for (let depth = 0; parent && parent !== el.form && depth < 6; depth++, parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            if (
                style.visibility === "hidden" &&
                style.opacity === "0" &&
                style.overflow === "hidden" &&
                style.display !== "contents" &&
                parent.getBoundingClientRect().height === 0
            )
                return true;
        }
    }
    if (el.getAttribute("aria-hidden") !== "true" || el.tabIndex !== -1) return false;
    const box = el.parentElement;
    const rect = box.getBoundingClientRect();
    const style = getComputedStyle(box);
    if (style.display === "contents" || style.overflow !== "hidden") return false;
    return (
        (rect.width === 0 && rect.height === 0) ||
        (rect.height <= 1 && style.visibility === "hidden" && inputStyle.visibility === "hidden")
    );
}

function formControls(form: HTMLFormElement) {
    // The native getter avoids controls named "elements". Image submitters
    // are omitted from this collection but can also override method and URL.
    const controls: HTMLFormControlsCollection = Object.getOwnPropertyDescriptor(
        HTMLFormElement.prototype,
        "elements"
    )!.get!.call(form);
    if (controls.length > 200) return;
    const root = form.getRootNode() as Document | ShadowRoot;
    const images = root.querySelectorAll<HTMLInputElement>('input[type="image"]');
    if (images.length > 200) return;
    return [...Array.from(controls), ...Array.from(images).filter((image) => image.form === form)];
}

// Arbitrary text is a separate manual override and still requires a POST form.
export function isPostForm(input: HTMLInputElement) {
    const form = input.form;
    if (form?.getAttribute("method")?.toLowerCase() !== "post") return false;
    return !!formControls(form)?.every(
        (el) => !el.hasAttribute("formmethod") || el.getAttribute("formmethod")?.toLowerCase() === "post"
    );
}

function safeForm(input: HTMLInputElement, emailStep: boolean) {
    const form = input.form;
    const demo = passkeyDemoOrigin(location.href);
    if (demo && (!form || !isPostForm(input))) return false;
    if (!form) return true;
    const safe = (action: string) => {
        try {
            const url = new URL(action, document.baseURI);
            if (demo) return url.href === demo + "/";
            return url.protocol === "https:" && url.origin === location.origin && !url.username && !url.password;
        } catch {
            return false;
        }
    };
    // The site owns submission. Check every possible destination independently
    // of the method, including submit buttons associated from outside the form.
    if (!safe(form.getAttribute("action") || location.href)) return false;
    const controls = formControls(form);
    if (!controls) return false;
    return controls.every((el) => {
        const action = el.getAttribute("formaction");
        if (action !== null && !safe(action || location.href)) return false;
        // Count other editable controls too, including ones the login scanner skips.
        return (
            !emailStep ||
            el === input ||
            isPasswordHelper(el) ||
            el.matches(
                'button,fieldset,input[type="hidden"],input[type="submit"],input[type="image"],input[type="button"],input[type="checkbox"]'
            )
        );
    });
}

export function accepts(input: HTMLInputElement, role: Role, emailStep = false) {
    if (
        !input.isConnected ||
        input.ownerDocument !== document ||
        input.matches(":disabled") ||
        input.readOnly ||
        (input.type === "email" && input.multiple) ||
        !safeForm(input, emailStep) ||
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

export function sameTargets(original: Targets, current?: Targets) {
    return (
        !!current &&
        current.username === original.username &&
        current.password === original.password &&
        current.totp === original.totp
    );
}

export function prepare(targets: Targets, automatic = false, anchor?: HTMLInputElement, approved?: () => boolean) {
    const fields = (Object.keys(targets) as Role[]).map((role) => {
        const input = targets[role]!;
        return {
            role,
            input,
            form: input.form,
            action: input.form?.getAttribute("action"),
            method: input.form?.getAttribute("method"),
            type: input.type,
            name: input.name,
            hint: input.getAttribute("autocomplete"),
        };
    });
    const emailStep = automatic && fields.length === 1 && targets.username?.type === "email";
    const valid = ({ input, role, form, action, method, type, name, hint }: (typeof fields)[number]) =>
        input.form === form &&
        form?.getAttribute("action") === action &&
        form?.getAttribute("method") === method &&
        input.type === type &&
        input.name === name &&
        input.getAttribute("autocomplete") === hint &&
        accepts(input, role, emailStep);
    if (!fields.length || !fields.every(valid)) return;
    // Keep this snapshot in the isolated document. A selection can replace
    // only the values present when the suggestion was prepared.
    const original: Values = {};
    for (const { role, input } of fields) original[role] = input.value;
    const sameGroup = (expected: Values) => {
        if (!fields.every(({ role, input }) => input.value === expected[role])) return false;
        if (!automatic) return true;
        const current = detectLogin(anchor);
        return (
            !!current &&
            Object.keys(current).length === fields.length &&
            fields.every((field) => current[field.role] === field.input && valid(field))
        );
    };
    const write = (values: Values, only?: "username" | "password"): Outcome => {
        // Partial fills still bind and revalidate both original controls.
        if (
            only !== undefined &&
            ((only !== "username" && only !== "password") ||
                !automatic ||
                !targets.username ||
                !targets.password ||
                Object.keys(values).length !== 1 ||
                !values[only])
        )
            return "changed";
        if (
            targets.username?.type === "email" &&
            !targets.password &&
            (!isLoginEmail(values.username) || Object.keys(values).length !== 1)
        )
            return "changed";
        const selected = only ? fields.filter(({ role }) => role === only) : fields;
        const ready = (field: (typeof fields)[number]) => {
            const { role, input } = field;
            const value = values[role];
            return value && valid(field) && (input.maxLength < 0 || value.length <= input.maxLength);
        };
        const expected = { ...original };
        if (!sameGroup(expected) || !selected.every(ready)) return "changed";
        let written = false;
        for (const field of selected) {
            // A site can move a field or change focus synchronously in its
            // username input handler. Check the picker again before each write.
            if (!sameGroup(expected) || !ready(field) || (approved && !approved()))
                return written ? "partial" : "changed";
            const { input, role } = field;
            const value = values[role]!;
            if (input.value === value) continue;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            expected[role] = value;
            written = true;
            input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            if (!input.isConnected || input.value !== value) return "partial";
        }
        return "filled";
    };
    return Object.assign(write, { unchanged: () => sameGroup(original) });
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
    const identifier =
        inputs.length === 2 && inputs.some(isPasswordHelper) ? inputs.find(isAccountIdentifier) : undefined;
    let fields = identifier ? [identifier] : inputs;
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
        if (accepts(first, "username") && accepts(second, "password")) return { username: first, password: second };
        return;
    }
    const tokens = hints(first);
    if (tokens.includes("one-time-code") && accepts(first, "totp")) return { totp: first };
    if (tokens.includes("current-password") && accepts(first, "password")) return { password: first };
    if (
        (identifier ||
            tokens.includes("username") ||
            (first.type === "email" && /sign[ _-]?in|log[ _-]?in/i.test(intent))) &&
        accepts(first, "username", first.type === "email")
    )
        return { username: first };
    return;
}

// The launcher may show several forms. Fill requests always run a fresh
// scan and must resolve a single group through detectLogin below.
export function* loginForms(): Generator<Targets> {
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
    for (const group of groups.values()) {
        const match = classify(group);
        if (match) yield match;
    }
}

export function detectLogin(anchor?: HTMLInputElement): Targets | undefined {
    let focus = anchor || document.activeElement;
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement;
    let single: Targets | undefined;
    let count = 0;
    for (const match of loginForms()) {
        if (Object.values(match).some((input) => input === focus)) return match;
        single = match;
        count++;
    }
    return !anchor && count === 1 ? single : undefined;
}
