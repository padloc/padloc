import { classifyLogin, type Rejection } from "./login-intent";
import {
    type ControlLists,
    readIdentifier,
    fieldForm,
    formControls,
    inactiveAuxiliary,
    inactivePassword,
    isPostForm,
    observeLogin,
} from "./login-observation";
import { passkeyDemoOrigin } from "../passkeys/protocol";
import { isLoginEmail } from "@padloc/core/src/login-email";
import { LoginStep, Role, Values, Outcome } from "./protocol";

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

export function isLoginInput(node: EventTarget | null): node is HTMLInputElement {
    return node instanceof HTMLInputElement && ["password", "text", "email", "tel", "number"].includes(node.type);
}

// Keep unsupported inputs distinct from no focus. They must not cause a
// fallback to a different form in the sidebar.
export function activeField() {
    let field = document.activeElement;
    while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
    return field instanceof HTMLInputElement ? field : undefined;
}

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

type GroupControls = { inactive: Set<Element>; lists: ControlLists };

type FieldRejection =
    | "unavailable-field"
    | "unsafe-destination"
    | "scan-limit"
    | "extra-control"
    | "not-visible"
    | "role-mismatch";

// Only set aside a single-choice locale control. An account picker, a
// payment selector or an unknown autocomplete hint still makes the step ambiguous.
function localeSelector(el: Element) {
    if (el.localName !== "select" || el.hasAttribute("multiple") || el.closest("[contenteditable]")) return false;
    const hint = el.getAttribute("autocomplete")?.trim() || "";
    if (/^(?:country(?:-name)?|language)$/i.test(hint)) return true;
    if (!/^(?:off|on)?$/i.test(hint)) return false;
    const name = el.getAttribute("name") || el.id || el.getAttribute("aria-label") || "";
    return /^(?:country(?:[ /_-]?(?:code|region))?|language|locale)$/i.test(name);
}

function extraControl(el: Element, input: HTMLInputElement, host?: Element, inactive?: Set<Element>) {
    if (el === input || el === host || inactive?.has(el)) return false;
    // Output elements belong to form.elements but only display status.
    if (el.localName === "output") return !!el.closest("[contenteditable]") || !!el.querySelector("[contenteditable]");
    if (host && el.localName.includes("-") && el.getAttribute("type") === "submit") return false;
    if (
        el.matches(
            'button,fieldset,input[type="hidden"],input[type="submit"],input[type="image"],input[type="button"],input[type="checkbox"]'
        )
    )
        return false;
    return !localeSelector(el) && !inactivePassword(el, input) && !inactiveAuxiliary(el);
}

function formRejection(
    input: HTMLInputElement,
    isolatedStep: boolean,
    group?: GroupControls
): FieldRejection | undefined {
    const form = fieldForm(input);
    const root = input.getRootNode();
    const host = !input.form && root instanceof ShadowRoot ? root.host : undefined;
    if (host?.matches("[disabled],[readonly],[form],[formaction],:disabled")) return "unavailable-field";
    const demo = passkeyDemoOrigin(location.href);
    if (demo && (!form || !isPostForm(input, group?.lists))) return "unsafe-destination";
    if (!form) return;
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
    if (!safe(form.getAttribute("action") || location.href)) return "unsafe-destination";
    const controls = formControls(form, group?.lists);
    if (!controls) return "scan-limit";
    for (const el of controls) {
        const action = el.getAttribute("formaction");
        if (action !== null && !safe(action || location.href)) return "unsafe-destination";
        if (isolatedStep && extraControl(el, input, host, group?.inactive)) return "extra-control";
    }
}

function matchesRole(input: HTMLInputElement, role: Role) {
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

function fieldRejection(
    input: HTMLInputElement,
    role: Role,
    isolatedStep: boolean,
    group?: GroupControls
): FieldRejection | undefined {
    if (
        !input.isConnected ||
        input.ownerDocument !== document ||
        input.matches(":disabled") ||
        input.readOnly ||
        (input.type === "email" && input.multiple)
    )
        return "unavailable-field";
    const reason = formRejection(input, isolatedStep, group);
    if (reason) return reason;
    if (!visible(input)) return "not-visible";
    if (!matchesRole(input, role)) return "role-mismatch";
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
    const emailStep =
        automatic && fields.length === 1 && !!targets.username && readIdentifier(targets.username).emailOnly;
    const valid = ({ input, role, form, action, method, type, name, hint }: (typeof fields)[number]) =>
        fieldForm(input) === form &&
        form?.getAttribute("action") === action &&
        form?.getAttribute("method") === method &&
        input.type === type &&
        input.name === name &&
        input.getAttribute("autocomplete") === hint &&
        !fieldRejection(input, role, emailStep);
    if (!fields.length || !fields.every(valid)) return;
    // Keep this snapshot in the isolated document. A selection can replace
    // only the values present when the suggestion was prepared.
    const original: Values = {};
    for (const { role, input } of fields) original[role] = input.value;
    const sameGroup = (expected: Values) => {
        if (!fields.every(({ role, input }) => input.value === expected[role])) return false;
        if (!automatic) return true;
        const current = resolveLogin(anchor);
        return (
            "targets" in current &&
            emailStep === (current.step === "email") &&
            Object.keys(current.targets).length === fields.length &&
            fields.every((field) => current.targets[field.role] === field.input && valid(field))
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

type Match = { step: LoginStep; targets: Targets };
export type Detection = Match | Rejection | { reason: FieldRejection };

// Recognition alone never authorizes a fill. Validate every member of the
// proposed group with the same checks as prepare(). Never downgrade a
// rejected pair to a single field just because one member was ineligible.
function detectGroup(inputs: HTMLInputElement[]): Detection {
    const observation = observeLogin(inputs);
    if ("reason" in observation) return observation;
    const match = classifyLogin(observation.facts);
    if ("reason" in match) return match;

    const { first, second, controls } = observation;
    const { step, isolated } = match;
    const targets: Targets =
        step === "login"
            ? { username: first, password: second }
            : step === "email"
            ? { username: first }
            : { [step]: first };
    for (const role of Object.keys(targets) as Role[]) {
        const reason = fieldRejection(targets[role]!, role, isolated, controls);
        if (reason) return { reason };
    }
    return { step, targets };
}

// Keep diagnostic codes in the isolated document. No page text or field
// values are included in rejections or sent to the extension worker.
export function* scanLoginForms(anchor?: HTMLInputElement): Generator<Detection> {
    const groups = new Map<Element, HTMLInputElement[]>();
    let budget = 5000,
        controls = 0;
    function collect(root: Document | ShadowRoot, depth: number): boolean {
        if (depth > 10) return false;
        const walker = document.createTreeWalker(root, 1);
        for (let node = walker.nextNode() as Element | null; node; node = walker.nextNode() as Element | null) {
            if (--budget < 0) return false;
            if (node.shadowRoot && !collect(node.shadowRoot, depth + 1)) return false;
            if (!isLoginInput(node)) continue;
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
    if (!collect(document, 0)) {
        yield { reason: "scan-limit" };
        return;
    }
    // An explicit field cannot use a different group. Keep the full
    // collection pass above so limits and form ownership still apply.
    for (const group of groups.values()) {
        if (!anchor || group.includes(anchor)) yield detectGroup(group);
    }
}

// The launcher may show several forms. A fill must resolve just one,
// and an explicit anchor must belong to it even when there is only one.
export function resolveLogin(anchor?: HTMLInputElement): Match | { reason: "ambiguous-forms" | "no-target" } {
    const focus = anchor || activeField();
    let single: Match | undefined;
    let count = 0;
    for (const result of scanLoginForms(anchor)) {
        if ("reason" in result) continue;
        if (Object.values(result.targets).some((input) => input === focus)) return result;
        single = result;
        count++;
    }
    if (anchor || !single) return { reason: "no-target" };
    return count === 1 ? single : { reason: "ambiguous-forms" };
}

export function detectLogin(anchor?: HTMLInputElement): Targets | undefined {
    const result = resolveLogin(anchor);
    return "targets" in result ? result.targets : undefined;
}
