// These hints identify the purpose of a step. They never authorize a target,
// exclude a competing control or establish that a form is safe to fill.
export const usernameHint = /^(?:section-\S+\s+)?username(?:\s+webauthn)?$/i;
export const emailHint = /^(?:section-\S+\s+)?email(?:\s+webauthn)?$/i;
const signIn = /^(?:sign|log)[ _-]?in\b/i;
const registration = /sign[ _-]?up|register|creat(e|ing) (an? )?account/i;
const otherPurpose = /reset|new[ _-]?pass|change[ _-]?pass|confirm[ _-]?pass|forgot|search|subscribe/i;
const email = /\be-?mail\b/i;
const phone = /\b(phone|mobile|tel)\b/i;

function label(input: HTMLInputElement) {
    const root = input.getRootNode() as Document | ShadowRoot;
    const ids = input.getAttribute("aria-labelledby")?.trim().split(/\s+/, 3) || [];
    const text = (element?: Element | null) => {
        const content = element?.textContent?.slice(0, 80) || "";
        // A recovery link may share a label with the current password.
        // Keep plain recovery prompts and any other negative signals intact.
        if (input.type !== "password" || input.getAttribute("autocomplete") !== "current-password") return content;
        const link = element?.querySelector("a[href]")?.textContent?.trim();
        if (!link || !/^forgot (your )?password\??$/i.test(link)) return content;
        const remaining = element!.textContent!.replace(link, "").trim();
        return /^password$/i.test(remaining) ? remaining : content;
    };
    return [
        input.getAttribute("aria-label"),
        input.placeholder,
        text(input.labels?.[0]),
        ...ids.map((id) => text(root.getElementById(id))),
    ].join(" ");
}

function contactField(input: HTMLInputElement) {
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    if (input.type !== "text" || !/^(?:off|on|tel(?:-national)?)?$/i.test(hint)) return false;
    const description = label(input);
    const name = [input.name, input.id].join(" ").replace(/_/g, " ");
    return email.test(description) && phone.test(description) && email.test(name) && phone.test(name);
}

// A text box can accept an address without declaring itself a username.
// In particular, "username" is sometimes just the field name. Require an
// address label and keep these steps out of the free-text override.
function labeledEmail(input: HTMLInputElement) {
    if (input.type !== "text" || !input.form) return false;
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    if (!emailHint.test(hint) && !/^(?:off|on)?$/i.test(hint)) return false;
    const name = /^(?:e[-_]?mail|user[-_]?name|account[-_]?name)$/i;
    if (!name.test(input.name) && !name.test(input.id)) return false;
    return email.test(label(input));
}

function labeledUsername(input: HTMLInputElement) {
    return (
        input.type === "text" &&
        !input.getAttribute("autocomplete")?.trim() &&
        input.name === "username" &&
        /\buser ?name\b/i.test(label(input))
    );
}

// Require independent account and address signals even alongside an inactive password.
export function inferredEmail(input: HTMLInputElement) {
    if (input.type !== "text" || !input.form) return false;
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    const account = /^(?:account|(?:user[-_]?)?login(?:[-_]?id)?)$/i;
    if (!account.test(input.name) && !account.test(input.id)) return false;
    if (emailHint.test(hint)) return true;
    if (hint && !/^(?:off|on)$/i.test(hint)) return false;
    const address = /^e[-_]?mail$/i;
    return (address.test(input.id) || address.test(input.name)) && email.test(label(input));
}

// The picker and the final write must agree on which steps only accept email.
export function emailOnly(input: HTMLInputElement) {
    return (
        input.type === "email" ||
        inferredEmail(input) ||
        contactField(input) ||
        (labeledEmail(input) && !labeledUsername(input)) ||
        (input.type === "text" &&
            input.name !== "username" &&
            emailHint.test(input.getAttribute("autocomplete")?.trim() || ""))
    );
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

const unrelated = /newsletter|contact|recover|payment|checkout|billing|invite|coupon|promo|marketing|mailing list/i;
const advance = /^(?:continue(?: with e-?mail)?|next|(?:log|sign) in(?: with password)?|get a one-time login code)$/i;

// Require both a login prompt and a compatible action. Many sites render
// the heading outside the form. Stop at a competing input, a separate region
// or the nearest heading, even when the URL itself looks like a login.
function emailFirst(form: HTMLFormElement, input: HTMLInputElement, intent: string) {
    if (input.form !== form || !form.contains(input) || unrelated.test(intent)) return false;
    const hint = input.getAttribute("autocomplete")?.trim() || "";
    if (input.type === "email") {
        if (!emailHint.test(hint) && !/^(?:off|on)?$/i.test(hint)) return false;
    } else if (!labeledEmail(input)) return false;

    const buttons = form.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button,input[type=submit]");
    if (buttons.length > 12) return false;
    const actions = Array.from(buttons)
        .filter((button) => button.form === form && button.type !== "reset")
        .map(promptText);
    if (
        !actions.some((text) => advance.test(text)) ||
        actions.some((text) => otherPurpose.test(text) || unrelated.test(text) || registration.test(text))
    )
        return false;

    let node: HTMLElement | null = form;
    for (let depth = 0; node && node !== document.body && depth <= 4; depth++, node = node.parentElement) {
        const controls = node.querySelectorAll<HTMLInputElement>(
            "input:not([type=hidden],[type=submit],[type=button]),textarea,select"
        );
        if (controls.length > 12 || Array.from(controls).some((control) => control.form !== form)) return false;
        const prompts = node.querySelectorAll<HTMLElement>("h1,h2,h3,[role=heading],p");
        if (prompts.length > 12) return false;
        let heading = false,
            login = false,
            addressTitle = false;
        for (const prompt of Array.from(prompts)) {
            if (prompt.closest("a,button,nav,footer") || prompt.querySelector("a,button")) continue;
            const text = promptText(prompt);
            if (!text) continue;
            const title = prompt.localName !== "p";
            if (!title && !signIn.test(text)) continue;
            if (
                otherPurpose.test(text) ||
                unrelated.test(text) ||
                (registration.test(text) && !/^log in or sign up$/i.test(text))
            )
                return false;
            heading ||= title;
            addressTitle ||= title && email.test(text);
            login ||= signIn.test(text);
        }
        if (login) return true;
        if (heading) {
            // A client-side back control need not navigate to another URL.
            const back = node.querySelector<HTMLElement>("a");
            return (
                addressTitle &&
                !!back &&
                actions.some((text) => /^continue with e-?mail$/i.test(text)) &&
                /^back to (?:login|sign in)$/i.test(promptText(back))
            );
        }
        if (node.matches("main,section,dialog,[role=dialog],[role=form]")) break;
    }
    return false;
}

// Without a form, require WebAuthn and an email hint, plus a nearby choice
// of sign-in providers. Never use a page-wide search for login vocabulary.
function providerChoices(input: HTMLInputElement) {
    if (
        input.type !== "email" ||
        !email.test(label(input)) ||
        !/^email\s+webauthn$/i.test(input.getAttribute("autocomplete")?.trim() || "")
    )
        return false;
    let node = input.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 6; depth++, node = node.parentElement) {
        if (
            node.querySelector("form,textarea,select") ||
            node.querySelectorAll("input:not([type=hidden])").length !== 1
        )
            return false;
        const buttons = Array.from(node.querySelectorAll("button"));
        if (buttons.length > 10 || buttons.some((button) => button.form || button.hasAttribute("formaction")))
            return false;
        const labels = buttons.map((button) => button.textContent?.trim().slice(0, 80) || "");
        if (labels.some((text) => otherPurpose.test(text) || registration.test(text))) return false;
        if (
            labels.some((text) => /^continue$/i.test(text)) &&
            labels.some((text) => /^(?:continue|sign in) with \S/i.test(text))
        )
            return true;
    }
    return false;
}

export function formIntent(form: HTMLFormElement | null, inputs: HTMLInputElement[], identifier?: HTMLInputElement) {
    const submit = form?.querySelector("button:not([type]),button[type=submit],input[type=submit]");
    const action = (submit instanceof HTMLInputElement ? submit.value : submit?.textContent || "").trim().slice(0, 80);
    const purpose = [form?.id, form?.getAttribute("action"), ...inputs.map(label)].join(" ");
    const names = inputs.map((input) => [input.id, input.name].join(" ")).join(" ");
    const intent = [purpose, names, action].join(" ");
    if (otherPurpose.test(intent) || registration.test(purpose)) return;
    const hint = identifier?.getAttribute("autocomplete")?.trim() || "";
    const address =
        identifier &&
        (identifier.type === "text" || identifier.type === "email") &&
        emailHint.test(hint) &&
        email.test(label(identifier)) &&
        /^e-?mail$/i.test(identifier.name);
    const combined = address && /^sign up or sign in$/i.test(action) && !registration.test(names);
    if (registration.test(names) || registration.test(action)) {
        if (!combined && !(identifier && usernameHint.test(hint) && signIn.test(action))) return;
    }
    const login = /sign[ _-]?in|log[ _-]?in/i.test(intent);
    if (!identifier || usernameHint.test(hint)) return { identifier: !!identifier };
    const emailLogin = login && identifier.type === "email";
    if (!form) return { identifier: emailLogin || providerChoices(identifier) };

    const heading = form.querySelector("h1,h2,[role=heading]")?.textContent?.trim().slice(0, 80) || "";
    if (otherPurpose.test(heading) || (registration.test(heading) && !signIn.test(heading) && !combined)) return;
    const namedLogin = submit?.getAttribute("name") || "";
    const username = labeledUsername(identifier) && /^sign[ _-]?in$/i.test(namedLogin) && /^next$/i.test(action);
    const contact = contactField(identifier) && (signIn.test(heading) || login) && /^continue\b/i.test(action);
    const firstStep = emailFirst(form, identifier, intent);
    return {
        identifier: emailLogin || username || contact || (address && (login || combined)) || firstStep,
        firstStep,
    };
}
