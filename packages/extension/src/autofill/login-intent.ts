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
        (input.type === "text" &&
            input.name !== "username" &&
            emailHint.test(input.getAttribute("autocomplete")?.trim() || ""))
    );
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
    const username =
        identifier.type === "text" &&
        !hint &&
        identifier.name === "username" &&
        /\buser ?name\b/i.test(label(identifier)) &&
        /^sign[ _-]?in$/i.test(namedLogin) &&
        /^next$/i.test(action);
    const contact = contactField(identifier) && (signIn.test(heading) || login) && /^continue\b/i.test(action);
    return { identifier: emailLogin || username || contact || (address && (login || combined)) };
}
