import {
    actionPurpose,
    compatibleHeadings,
    formPurpose,
    identifier,
    identifierAction,
    type IdentifierContext,
    type LoginFacts,
    loginPrompt,
    nextSubmit,
    type Rejection,
    signInSubmit,
    standaloneLogin,
    usernameHint,
} from "./login-intent";

// An input in a form-associated custom element has no native input.form.
// Bind it to the outer form for grouping, destination checks and stale writes.
export function fieldForm(input: HTMLInputElement) {
    if (input.form) return input.form;
    const root = input.getRootNode();
    return root instanceof ShadowRoot ? root.host.closest("form") : null;
}

// Shared only while examining a single group synchronously. A fresh scan or
// a write always reads the native form collection again.
export type ControlLists = Map<HTMLFormElement, Element[]>;
export function formControls(form: HTMLFormElement, lists?: ControlLists) {
    const known = lists?.get(form);
    if (known) return known;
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
    const all = [...Array.from(controls), ...Array.from(images).filter((image) => image.form === form)];
    lists?.set(form, all);
    return all;
}

// Arbitrary text is a separate manual override and still requires a POST form.
export function isPostForm(input: HTMLInputElement, lists?: ControlLists) {
    const form = input.form;
    if (form?.getAttribute("method")?.toLowerCase() !== "post") return false;
    return !!formControls(form, lists)?.every(
        (el) => !el.hasAttribute("formmethod") || el.getAttribute("formmethod")?.toLowerCase() === "post"
    );
}

function label(input: HTMLInputElement, pairedSignIn = false) {
    const root = input.getRootNode() as Document | ShadowRoot;
    const ids = input.getAttribute("aria-labelledby")?.trim().split(/\s+/, 3) || [];
    const text = (element?: Element | null) => {
        const raw = element?.textContent || "";
        const content = raw.slice(0, 80);
        // A recovery link may share a label with the current password.
        // Keep plain recovery prompts and any other negative signals intact.
        if (input.type !== "password" || (!pairedSignIn && input.getAttribute("autocomplete") !== "current-password"))
            return content;
        const link = element?.querySelector("a[href]")?.textContent?.trim();
        if (!link || !/^forgot (your )?password\??$/i.test(link)) return content;
        const remaining = raw.replace(link, "").trim();
        return /^password$/i.test(remaining) ? remaining : content;
    };
    return [
        input.getAttribute("aria-label"),
        input.placeholder,
        text(input.labels?.[0]),
        ...ids.map((id) => text(root.getElementById(id))),
    ].join(" ");
}

function promptText(el: HTMLElement) {
    if (el.closest("[hidden],[inert],[aria-hidden=true]")) return "";
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return "";
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility !== "visible" || style.opacity === "0") return "";
    return (el instanceof HTMLInputElement ? el.value : el.innerText ?? el.textContent ?? "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 100);
}

function autocomplete(input: HTMLInputElement) {
    return input.getAttribute("autocomplete")?.trim() || "";
}

export function readIdentifier(input: HTMLInputElement, description = label(input), lists?: ControlLists) {
    const { type, name, id, multiple } = input;
    const hint = autocomplete(input);
    return identifier({
        type,
        name,
        id,
        multiple,
        hint,
        label: description,
        nativeForm: !!input.form,
        post: type === "text" && name === "username" && hint === "email" && isPostForm(input, lists),
    });
}

function headingText(el: HTMLElement) {
    // A role attribute must never turn typed data into a login prompt.
    if (el instanceof HTMLInputElement || el.closest("button,a,nav,footer") || el.querySelector("a,button")) return "";
    return promptText(el);
}

// Stop at the nearest heading or sign-in paragraph. Wider scopes include
// inner nodes again, so read each prompt at most once in this observation.
function identifierContext(
    form: HTMLFormElement,
    input: HTMLInputElement,
    emailOnly: boolean,
    emailSignIn: boolean
): IdentifierContext | undefined {
    if (input.form !== form || !form.contains(input)) return;
    const buttons = form.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLAnchorElement>(
        "button,input[type=submit],a[role=button]:not([href],[formaction],[form])"
    );
    if (buttons.length > 12) return;
    const actions = Array.from(buttons)
        .filter((button) =>
            "form" in button
                ? button.form === form && button.type !== "reset"
                : emailOnly && button.closest("form") === form
        )
        .map(promptText);
    const action = identifierAction(actions, emailOnly);
    if (!action) return;
    const seen = new Set<HTMLElement>();
    let node: HTMLElement | null = form;
    for (let depth = 0; node && node !== document.body && depth <= 4; depth++, node = node.parentElement) {
        const controls = node.querySelectorAll<HTMLInputElement>(
            "input:not([type=hidden],[type=submit],[type=button]),textarea,select"
        );
        if (controls.length > 12 || Array.from(controls).some((control) => control.form !== form)) return;
        const candidates = node.querySelectorAll<HTMLElement>("h1,h2,h3,[role=heading],p");
        if (candidates.length > 12) return;
        const titles: string[] = [];
        for (const prompt of Array.from(candidates)) {
            if (seen.has(prompt)) continue;
            seen.add(prompt);
            if (prompt instanceof HTMLInputElement) return;
            const text = headingText(prompt);
            if (text && (prompt.localName !== "p" || loginPrompt(text, emailOnly))) titles.push(text);
        }
        if (titles.length) {
            const link = action === "continue-with-email" && node.querySelector("a");
            return { action, titles, back: link ? promptText(link) : "" };
        }
        if (node.matches("main,section,dialog,[role=dialog],[role=form]")) break;
    }
    if (action === "joint" || action === "sign-in") return { action, titles: [], back: "" };
    if (emailSignIn && action === "advance") return { action: "sign-in", titles: [], back: "" };
}

function nearbyHeadings(node: Element) {
    const headings = node.querySelectorAll<HTMLElement>("h1,h2,h3,[role=heading]");
    if (headings.length <= 6) return Array.from(headings, headingText).filter(Boolean);
}

// A standalone email needs a local action and independent login evidence.
// Never combine controls from different forms or climb out of a dialog.
function nearbyLogin(input: HTMLInputElement, loginAddress: boolean) {
    let node = input.parentElement;
    const labels = new Map<HTMLButtonElement, string>();
    for (let depth = 0; node && node !== document.body && depth < 8; depth++, node = node.parentElement) {
        if (
            node.querySelector("form,textarea,select,[contenteditable],[formaction],input[form]") ||
            node.querySelectorAll("input:not([type=hidden],[type=checkbox])").length !== 1 ||
            node.querySelectorAll("input[type=checkbox]").length > 1
        )
            return false;
        const buttons = node.querySelectorAll("button");
        if (buttons.length > 10) return false;
        for (const button of Array.from(buttons)) {
            if (button.form || button.hasAttribute("form")) return false;
            if (!labels.has(button)) labels.set(button, promptText(button));
        }
        const titles = nearbyHeadings(node);
        if (!titles) return false;
        const decision = standaloneLogin(Array.from(labels.values()), titles, loginAddress, !autocomplete(input));
        if (decision !== undefined) return decision;
        if (node.matches("main,section,dialog,[role=dialog],[role=form]")) break;
    }
    return false;
}

// A failed hit test alone cannot distinguish a later step from a live field
// behind a dialog or below the viewport. Only exclude an empty password with
// evidence of deliberate hiding. Offscreen placement alone is insufficient.
type PasswordLayout = {
    emailStep: boolean;
    current: boolean;
    skipped: boolean;
    hidden: boolean;
    offscreen: boolean;
};

function collapsedContainer(parent: Element, style: CSSStyleDeclaration, field: PasswordLayout, concealed: boolean) {
    const { width, height, top } = parent.getBoundingClientRect();
    const clipped = ["hidden", "clip"].includes(style.overflowY || style.overflow);
    const transparent = style.opacity === "0";
    const hidden = field.hidden && style.visibility === "hidden";
    const skipped = field.skipped && concealed;

    // An email step may retain an empty password in a collapsed row. Its
    // name, exact width and positioning scheme don't identify its purpose.
    if (field.emailStep && height <= 1 && (hidden || (transparent && field.offscreen) || (skipped && clipped)))
        return true;
    if (
        field.skipped &&
        field.current &&
        parent.getAttribute("aria-hidden") === "true" &&
        style.position === "fixed" &&
        height === 0 &&
        top >= innerHeight &&
        field.offscreen
    )
        return true;

    // A collapsed full-width row is distinct from a zero-sized helper.
    if (skipped && height === 0 && (transparent || (clipped && width === 0))) return true;
    if (!clipped) return false;
    if (width > 0 && height === 0 && !transparent) return true;
    return height <= 1 && hidden && (skipped || (height === 0 && transparent));
}

// An absolutely positioned password can escape a clipped ancestor. Require
// its positioning container to be inside a fully collapsed clipping box.
function clippedPassword(input: HTMLInputElement, partner: HTMLInputElement) {
    const container = input.parentElement;
    const clip = container?.parentElement;
    if (
        !clip ||
        !container ||
        !input.form ||
        input.form !== partner.form ||
        input.tabIndex !== -1 ||
        input.getAttribute("aria-hidden") !== "true" ||
        !readIdentifier(partner).address
    )
        return false;
    const positioner = getComputedStyle(container);
    if (positioner.display === "contents" || positioner.position !== "relative") return false;
    const { width, height } = clip.getBoundingClientRect();
    const style = getComputedStyle(clip);
    return width === 0 && height === 0 && style.display === "block" && ["hidden", "clip"].includes(style.overflow);
}

export function inactivePassword(el: Element, partner: HTMLInputElement) {
    if (!(el instanceof HTMLInputElement) || el.type !== "password" || el.value || !el.parentElement) return false;
    const hint = autocomplete(el).toLowerCase();
    if (!["", "current-password", "password", "off"].includes(hint)) return false;
    const style = getComputedStyle(el);
    const emailStep = partner.type === "email";
    if (style.display === "none") return emailStep || hint !== "off" || (!el.name && !el.id);
    if (style.position === "fixed") return style.opacity === "0";
    if (style.position === "absolute")
        return style.opacity === "0" || (hint === "current-password" && clippedPassword(el, partner));

    const rect = el.getBoundingClientRect();
    const field = {
        emailStep,
        current: hint === "current-password",
        skipped: el.tabIndex === -1,
        hidden: style.visibility === "hidden",
        offscreen:
            rect.top >= innerHeight || (emailStep && (rect.bottom <= 0 || rect.left >= innerWidth || rect.right <= 0)),
    };
    let concealed = el.getAttribute("aria-hidden") === "true";
    let parent: Element | null = el.parentElement;
    for (let depth = 0; parent && parent !== el.form && depth < 8; depth++, parent = parent.parentElement) {
        const container = getComputedStyle(parent);
        if (container.display === "none") return true;
        if (container.display === "contents") continue;
        concealed ||= parent.getAttribute("aria-hidden") === "true";
        if (field.skipped && concealed && rect.width === 0 && rect.height === 0) return true;
        if (collapsedContainer(parent, container, field, concealed)) return true;
    }
    return false;
}

// Only exclude a known auxiliary control when deliberately unmounted by CSS.
// Hidden inputs with user-entered data or an unrelated purpose still count.
export function inactiveAuxiliary(el: Element) {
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
    return hiddenByDisplay(el);
}

function hiddenByDisplay(el: Element) {
    let node: Element | null = el;
    for (let depth = 0; node && depth < 8 && node.localName !== "form"; depth++, node = node.parentElement) {
        if (getComputedStyle(node).display === "none") return true;
    }
    return false;
}

// Only consider an extra field inactive when it has no rendered box and CSS
// removes it from layout. A failed hit test, opacity or size alone never counts.
function inactivePairField(input: HTMLInputElement) {
    return !input.getClientRects().length && hiddenByDisplay(input) && !input.value && !input.validity.badInput;
}

function codeField(input: HTMLInputElement) {
    return (
        ["text", "tel", "number"].includes(input.type) &&
        /^(?:section-\S+\s+)?one-time-code$/i.test(autocomplete(input))
    );
}

// Some forms mirror the submitted pair in a single hidden container and
// keep an alternative phone entry step. Never discard a lone password.
function mirrorsPair(extras: HTMLInputElement[], username: HTMLInputElement) {
    const mirrors = extras.filter((el) => el.type !== "tel" || !!autocomplete(el));
    const [user, secret] = mirrors;
    return (
        mirrors.length === 2 &&
        user.type === username.type &&
        secret.type === "password" &&
        !!user.parentElement &&
        user.parentElement === secret.parentElement &&
        getComputedStyle(user.parentElement).display === "none" &&
        /^_?username$/i.test(user.name) &&
        /^_?password$/i.test(secret.name) &&
        !autocomplete(user) &&
        /^(?:off)?$/i.test(autocomplete(secret))
    );
}

function compatibleExtras(
    username: HTMLInputElement,
    password: HTMLInputElement,
    extras: HTMLInputElement[],
    signIn: boolean
) {
    if (!["text", "email", "tel"].includes(username.type) || password.type !== "password") return false;
    const userHint = autocomplete(username);
    const passwordHint = autocomplete(password);
    const marked = usernameHint.test(userHint);
    const current = /^(?:section-\S+\s+)?current-password(?:\s+webauthn)?$/i.test(passwordHint);
    // Explicit login pairs can coexist with empty text traps or a later code step.
    if (marked && current && extras.every((el) => (el.type === "text" && !autocomplete(el)) || codeField(el)))
        return true;

    if (!signIn) return false;
    if (current && (marked || (username.type === "email" && /^email$/i.test(userHint))))
        return mirrorsPair(extras, username);

    // Without autocomplete, require independent names for the pair and
    // evidence that the one extra control belongs to a later code step.
    const [extra] = extras;
    const namedCode = /^(?:two[-_]?factor|2fa|totp|otp)(?:[-_]?(?:code|field))?$/i;
    return (
        extras.length === 1 &&
        !userHint &&
        !passwordHint &&
        /^username(?:[-_]?field)?$/i.test(username.name) &&
        /^password(?:[-_]?field)?$/i.test(password.name) &&
        (codeField(extra) || (extra.type === "text" && !autocomplete(extra) && namedCode.test(extra.name || extra.id)))
    );
}

const ambiguous = (): Rejection => ({ reason: "ambiguous-fields" });

type Candidates =
    | {
          first: HTMLInputElement;
          second?: HTMLInputElement;
          helper?: HTMLInputElement;
          extras?: HTMLInputElement[];
          auxiliary: boolean;
          inactive: Set<Element>;
      }
    | Rejection;

// Narrow the group before reading labels or walking any nearby prompts.
function candidates(inputs: HTMLInputElement[]): Candidates {
    if (inputs.some((input) => /(?:^|\s)new-password(?:$|\s)/i.test(autocomplete(input))))
        return { reason: "new-password" };
    const inactive = new Set<Element>(inputs.filter(inactiveAuxiliary));
    const fields = inputs.filter((input) => !inactive.has(input));
    const auxiliary = inactive.size > 0;
    if (!fields.length || (auxiliary && fields.length > 2)) return ambiguous();
    if (fields.length > 2) {
        // At most a pair, its two mirrors and a phone alternative. Require
        // one native form, so external or shadow fields cannot be dismissed.
        const form = fields[0].form;
        if (fields.length > 5 || !form || fields.some((el) => el.form !== form || el.closest("form") !== form))
            return ambiguous();
        const extras = fields.filter(inactivePairField);
        const pair = fields.filter((el) => !extras.includes(el));
        if (pair.length !== 2) return ambiguous();
        // Both remaining fields must pass normal eligibility. Do not retry
        // with a single identifier if the password is unavailable.
        return { first: pair[0], second: pair[1], extras, auxiliary, inactive };
    }
    const helper = fields.length === 2 ? fields.find((input, i) => inactivePassword(input, fields[1 - i])) : undefined;
    if (helper) inactive.add(helper);
    const [first, second] = fields.filter((input) => !inactive.has(input));
    // A shared outer form must not join unrelated shadow controls into a pair.
    if (second && first.getRootNode() !== second.getRootNode()) return { reason: "different-roots" };

    return { first, second, helper, auxiliary, inactive };
}

// One synchronous group observation. Keep all labels, including those of
// inactive controls, for negative purpose checks. Never snapshot input values.
export function observeLogin(inputs: HTMLInputElement[]) {
    const group = candidates(inputs);
    if ("reason" in group) return group;
    const { first, second, auxiliary, helper, inactive, extras } = group;
    const form = fieldForm(first);
    const submitters = form?.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
        "button:not([type]),button[type=submit],input[type=submit]"
    );
    const submit = submitters?.[0];
    const action = (submit instanceof HTMLInputElement ? submit.value : submit?.textContent || "").trim().slice(0, 80);
    // Only read rendered text and headings when the submitter can supply login evidence.
    const loginLabel = (second?.type === "password" || first.type === "text" || !!helper) && signInSubmit.test(action);
    const nextLabel = first.type === "text" && nextSubmit.test(action);
    const visibleSubmit =
        (loginLabel || nextLabel) &&
        !!form &&
        submitters?.length === 1 &&
        !!submit &&
        submit.form === form &&
        action === promptText(submit);
    const signIn = visibleSubmit && loginLabel && compatibleHeadings(nearbyHeadings(form));
    const pairedSignIn = second?.type === "password" && signIn;
    if (second && extras && !compatibleExtras(first, second, extras, pairedSignIn)) return ambiguous();
    const labels = inputs.map((input) => label(input, pairedSignIn));
    const lists: ControlLists = new Map();
    const field = readIdentifier(first, labels[inputs.indexOf(first)], lists);
    const single = !second && first.type !== "password" && !field.explicitUsername;
    const explicitLogin =
        pairedSignIn && field.explicitUsername && autocomplete(second).toLowerCase() === "current-password";
    const usernameStep = (field.mixedLogin && signIn) || (field.labeledUsername && visibleSubmit && nextLabel);
    const emailSignIn = field.address && signIn && !!helper && getComputedStyle(helper).display === "none";
    const facts: LoginFacts = {
        first: field,
        paired: !!second,
        hasInactiveExtras: !!extras,
        auxiliary,
        helper: !!helper,
        purpose: [
            formPurpose(form?.id || "", pairedSignIn),
            actionPurpose(form?.getAttribute("action") || "", explicitLogin),
            ...labels,
        ].join(" "),
        names: inputs.map((input) => [input.id, input.name].join(" ")).join(" "),
        action,
        standaloneLogin: !form && single && field.standaloneEmail && nearbyLogin(first, field.loginAddress),
        form:
            form && single
                ? {
                      heading: form.querySelector("h1,h2,[role=heading]")?.textContent?.trim().slice(0, 80) || "",
                      submitName: submit?.getAttribute("name") || "",
                      context:
                          field.emailStep || usernameStep
                              ? identifierContext(form, first, field.emailOnly, emailSignIn)
                              : undefined,
                  }
                : undefined,
    };
    return { first, second, facts, controls: { inactive, lists } };
}
