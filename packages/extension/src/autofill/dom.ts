import { emailHint, emailOnly, formIntent, inferredEmail, usernameHint } from "./login-intent";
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
            // A zero blur on the field or its wrapper has no visual effect.
            // Reject filter chains and any opacity filter on an ancestor.
            (style.filter &&
                style.filter !== "none" &&
                !(input instanceof HTMLInputElement && style.filter === "blur(0px)") &&
                !(el === input && el instanceof HTMLInputElement && style.filter === "opacity(1)"))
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

// Both the inline launcher and sidebar observe these form and layout changes.
export const loginAttributes = [
    "type",
    "id",
    "name",
    "autocomplete",
    "placeholder",
    "aria-label",
    "aria-labelledby",
    "form",
    "action",
    "formaction",
    "method",
    "formmethod",
    "disabled",
    "readonly",
    "multiple",
    "tabindex",
    "hidden",
    "inert",
    "aria-hidden",
    "class",
    "style",
];

export function containsInput(node: EventTarget | null) {
    return node instanceof Element && (node.matches("input") || !!node.querySelector("input"));
}

// A CSS entrance animation can finish without a DOM mutation. Recheck the
// actual fields after it settles, never infer visibility from the event.
export function onLoginAnimationEnd(schedule: () => void, signal?: AbortSignal) {
    const settled = ({ target }: Event) => {
        if (containsInput(target)) schedule();
    };
    for (const name of ["transitionend", "animationend"]) {
        document.addEventListener(name, settled, { capture: true, signal });
    }
}

export function isAccountIdentifier(input: HTMLInputElement) {
    if (input.multiple || (input.type !== "email" && input.type !== "text")) return false;
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    return (
        usernameHint.test(hint) ||
        (input.type === "text" && input.name === "username" && hint === "email" && isPostForm(input)) ||
        (input.type === "email" && input.name === "username" && emailHint.test(hint)) ||
        inferredEmail(input)
    );
}

// A failed hit test alone cannot distinguish a later step from a live field
// behind a dialog or below the viewport. Require evidence of deliberate hiding.
// Only an empty password can be excluded, never offered as a fill target.
function inactivePassword(el: Element, emailStep = false) {
    if (!(el instanceof HTMLInputElement) || el.type !== "password" || el.value || !el.parentElement) return false;
    const hint = el.getAttribute("autocomplete")?.trim().toLowerCase() || "";
    if (!["", "current-password", "password", "off"].includes(hint)) return false;
    const style = getComputedStyle(el);
    if (style.display === "none") return hint !== "off" || (!el.name && !el.id);
    // Absolutely positioned, transparent helpers can retain a full-size box.
    if (style.position === "fixed" || style.position === "absolute") return style.opacity === "0";

    const skipped = el.tabIndex === -1;
    let concealed = el.getAttribute("aria-hidden") === "true";
    const rect = el.getBoundingClientRect();
    let parent: Element | null = el.parentElement;
    for (let depth = 0; parent && parent !== el.form && depth < 8; depth++, parent = parent.parentElement) {
        const container = getComputedStyle(parent);
        if (container.display === "none") return true;
        if (container.display === "contents") continue;
        concealed ||= parent.getAttribute("aria-hidden") === "true";
        if (skipped && concealed && rect.width === 0 && rect.height === 0) return true;
        const box = parent.getBoundingClientRect();
        const clipped = ["hidden", "clip"].includes(container.overflowY || container.overflow);
        // A later password step can retain its layout inside a collapsed
        // container. Only set it aside for email, never a username or password.
        if (
            emailStep &&
            box.height === 0 &&
            container.visibility === "hidden" &&
            style.visibility === "hidden" &&
            (hint === "current-password" || (!hint && el.name === "password"))
        )
            return true;
        if (
            emailStep &&
            skipped &&
            hint === "current-password" &&
            clipped &&
            container.position === "absolute" &&
            parent.getAttribute("aria-hidden") === "true" &&
            box.height === 1 &&
            box.width === 1
        )
            return true;
        // Some credential helpers sit under a zero-height, fixed wrapper
        // beyond the bottom of the viewport. Being offscreen alone is insufficient.
        if (
            skipped &&
            hint === "current-password" &&
            parent.getAttribute("aria-hidden") === "true" &&
            container.position === "fixed" &&
            box.height === 0 &&
            box.top >= innerHeight &&
            rect.top >= innerHeight
        )
            return true;
        if (skipped && concealed && box.height === 0 && (container.opacity === "0" || (clipped && box.width === 0)))
            return true;
        if (!clipped) continue;
        // A collapsed full-width row is distinct from a zero-sized helper:
        // the latter also requires aria-hidden and removal from the tab order.
        if (box.width > 0 && box.height === 0 && container.opacity !== "0") return true;
        if (
            box.height <= 1 &&
            container.visibility === "hidden" &&
            style.visibility === "hidden" &&
            ((skipped && concealed) || (box.height === 0 && container.opacity === "0"))
        )
            return true;
    }
    return false;
}

// Only exclude a known auxiliary control when deliberately unmounted by CSS.
// Hidden inputs with user-entered data or an unrelated purpose still count.
function inactiveAuxiliary(el: Element) {
    if (el.localName === "textarea") {
        const area = el as HTMLTextAreaElement;
        return (
            /^(?:g-recaptcha|h-captcha)-response$/.test(area.name) &&
            !area.value &&
            !area.hasAttribute("autocomplete") &&
            getComputedStyle(area).display === "none"
        );
    } else if (el instanceof HTMLInputElement) {
        if (el.type !== "text" || el.value) return false;
        const hint = el.getAttribute("autocomplete") || "";
        const captcha = /^captcha(?:[-_]?code)?$/i.test(el.name) && hint === "off";
        const mirror = usernameHint.test(hint) && el.tabIndex === -1 && el.getAttribute("aria-hidden") === "true";
        if (!captcha && !mirror) return false;
    } else if (!el.matches("select") || !/^phone[-_]?code$/i.test(el.getAttribute("name") || "")) return false;
    let node: Element | null = el;
    for (let depth = 0; node && depth < 8 && node.localName !== "form"; depth++, node = node.parentElement) {
        if (getComputedStyle(node).display === "none") return true;
    }
    return false;
}

// An input in a form-associated custom element has no native input.form.
// Bind it to the outer form for grouping, destination checks and stale writes.
function fieldForm(input: HTMLInputElement) {
    if (input.form) return input.form;
    const root = input.getRootNode();
    return root instanceof ShadowRoot ? root.host.closest("form") : null;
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

function safeForm(input: HTMLInputElement, isolatedStep: boolean) {
    const form = fieldForm(input);
    const root = input.getRootNode();
    const host = !input.form && root instanceof ShadowRoot ? root.host : undefined;
    if (host?.matches("[disabled],[readonly],[form],[formaction],:disabled")) return false;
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
            !isolatedStep ||
            el === input ||
            el === host ||
            // Output elements belong to form.elements but only display status.
            (el.localName === "output" && !el.closest("[contenteditable]") && !el.querySelector("[contenteditable]")) ||
            inactivePassword(el, input.type === "email") ||
            inactiveAuxiliary(el) ||
            (host && el.localName.includes("-") && el.getAttribute("type") === "submit") ||
            el.matches(
                'button,fieldset,input[type="hidden"],input[type="submit"],input[type="image"],input[type="button"],input[type="checkbox"]'
            )
        );
    });
}

export function accepts(input: HTMLInputElement, role: Role, isolatedStep = false) {
    if (
        !input.isConnected ||
        input.ownerDocument !== document ||
        input.matches(":disabled") ||
        input.readOnly ||
        (input.type === "email" && input.multiple) ||
        !safeForm(input, isolatedStep) ||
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
        const form = fieldForm(input);
        return {
            role,
            input,
            form,
            action: form?.getAttribute("action"),
            method: form?.getAttribute("method"),
            type: input.type,
            name: input.name,
            hint: input.getAttribute("autocomplete"),
        };
    });
    const emailStep = automatic && fields.length === 1 && !!targets.username && emailOnly(targets.username);
    const valid = ({ input, role, form, action, method, type, name, hint }: (typeof fields)[number]) =>
        fieldForm(input) === form &&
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
            (!targets.username || !!targets.password || emailStep === emailOnly(targets.username)) &&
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
            targets.username &&
            !targets.password &&
            (targets.username.type === "email" || emailStep) &&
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

function recognize(inputs: HTMLInputElement[]): Targets | undefined {
    if (!inputs.length || inputs.some((input) => hints(input).includes("new-password"))) return;

    // Keep ambiguity checks on the whole group. Never turn a blocked pair into
    // a single-field fill just because one of the inputs fails accepts().
    let fields = inputs.filter((input) => !inactiveAuxiliary(input));
    const auxiliary = fields.length !== inputs.length;
    if (!fields.length || (auxiliary && fields.length > 2)) return;
    if (fields.length > 2) {
        fields = fields.filter((input) => !isHiddenTextField(input));
        if (
            fields.length !== 2 ||
            !hints(fields[0]).includes("username") ||
            !hints(fields[1]).includes("current-password")
        )
            return;
    }
    const emailPair = fields.length === 2 && fields.some((field) => field.type === "email");
    const helper = fields.length === 2 ? fields.find((input) => inactivePassword(input, emailPair)) : undefined;
    if (helper) fields = fields.filter((input) => input !== helper);
    const [first, second] = fields;
    // Auxiliary controls can only be set aside for a single address. They
    // must never turn an ambiguous group into a password or OTP target.
    if (auxiliary && (second || !emailOnly(first) || (!helper && first.type !== "text"))) return;
    const intent = formIntent(fieldForm(first), inputs, !second && first.type !== "password" ? first : undefined);
    if (!intent) return;
    if (helper && !isAccountIdentifier(first)) {
        const hint = helper.getAttribute("autocomplete")?.trim().toLowerCase();
        if (
            first.type !== "email" ||
            !intent.firstStep ||
            !(hint === "current-password" || (!hint && helper.name === "password"))
        )
            return;
    }
    if (second) {
        // A shared outer form can establish context for a web component,
        // but must not join unrelated shadow controls into a credential pair.
        if (first.getRootNode() !== second.getRootNode()) return;
        return { username: first, password: second };
    }
    const tokens = hints(first);
    if (tokens.includes("one-time-code")) return { totp: first };
    if (tokens.includes("current-password")) return { password: first };
    if (helper || tokens.includes("username") || intent.identifier) return { username: first };
}

// Recognition alone never authorizes a fill. Validate every member of the
// proposed group, using the same role and destination checks as prepare().
function classify(inputs: HTMLInputElement[]) {
    const targets = recognize(inputs);
    if (!targets) return;
    const isolated =
        !!targets.username &&
        !targets.password &&
        (emailOnly(targets.username) || !isAccountIdentifier(targets.username));
    if ((Object.keys(targets) as Role[]).every((role) => accepts(targets[role]!, role, isolated))) return targets;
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
                fieldForm(node) ||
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
