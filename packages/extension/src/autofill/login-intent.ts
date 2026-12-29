import type { LoginStep } from "./protocol";

// These hints identify the purpose of a step. They never authorize a target,
// exclude a competing control or establish that a form is safe to fill.
export const usernameHint = /^(?:section-\S+\s+)?username(?:\s+webauthn)?$/i;
const emailHint = /^(?:section-\S+\s+)?email(?:\s+webauthn)?$/i;
const signIn = /^(?:sign|log)[ _-]?in\b/i;
const jointPhrase =
    /\b(?:(?:sign|log) ?in or (?:sign ?up|join|register|create an? account)|(?:sign ?up|join|register|create an? account) or (?:log|sign) ?in|an(?:zu)?melden oder (?:zu )?registrieren|registrieren oder an(?:zu)?melden)\b/i;
const registration = /sign[ _-]?up|register|creat(e|ing) (an? )?account/i;
const otherPurpose = /reset|new[ _-]?pass|change[ _-]?pass|confirm[ _-]?pass|forgot|search|subscribe/i;
const unrelated = /newsletter|contact|recover|payment|checkout|billing|invite|coupon|promo|marketing|mailing list/i;
const advance = /^(?:continue(?: with e-?mail)?|next|(?:log|sign) in(?: with password)?|get a one-time login code)$/i;
const email = /\be-?mail\b/i;
const phone = /\b(phone|mobile|tel)\b/i;

type FieldFacts = {
    type: string;
    name: string;
    id: string;
    hint: string;
    label: string;
    multiple: boolean;
    nativeForm: boolean;
    post: boolean;
};

function contactField({ type, hint, label, name, id }: FieldFacts) {
    if (type !== "text" || !/^(?:off|on|tel(?:-national)?)?$/i.test(hint)) return false;
    const names = [name, id].join(" ").replace(/_/g, " ");
    return email.test(label) && phone.test(label) && email.test(names) && phone.test(names);
}

// Require independent account and address signals even alongside an inactive password.
function inferredEmail({ type, nativeForm, hint, name, id, label }: FieldFacts) {
    if (type !== "text" || !nativeForm) return false;
    const account = /^(?:account|(?:user[-_]?)?login(?:[-_]?id)?)$/i;
    if (!account.test(name) && !account.test(id)) return false;
    if (emailHint.test(hint)) return true;
    if (hint && !/^(?:off|on)$/i.test(hint)) return false;
    const address = /^e[-_]?mail$/i;
    return (address.test(id) || address.test(name)) && email.test(label);
}

// Use the same evidence for recognition, sidebar choices and the final write.
// An address label alone never authorizes the free-text override.
export function identifier(field: FieldFacts) {
    const { type, multiple, name, id, label, hint, nativeForm, post } = field;
    const text = type === "text";
    const address = type === "email";
    const username = usernameHint.test(hint);
    const emailLabel = email.test(label);
    const emailToken = emailHint.test(hint);
    const addressHint = emailToken || /^(?:off|on)?$/i.test(hint);
    const addressName = /^(?:e[-_]?mail|user[-_]?name|account[-_]?name)$/i;
    const labeled = text && nativeForm && addressHint && emailLabel && (addressName.test(name) || addressName.test(id));
    const named = text && !hint && name === "username" && /\buser ?name\b/i.test(label);
    const contact = contactField(field);
    const inferred = inferredEmail(field);
    return {
        type,
        hint,
        explicitUsername: username,
        labeledUsername: named,
        mixedLogin: text && !hint && name === "login" && /\be-?mail(?: address)? or user ?name\b/i.test(label),
        contact,
        address: (text || address) && emailToken && emailLabel && /^e-?mail$/i.test(name),
        account:
            !multiple &&
            (address || text) &&
            (username || inferred || (name === "username" && (address ? emailToken : hint === "email" && post))),
        emailOnly: address || inferred || contact || (labeled && !named) || (text && name !== "username" && emailToken),
        emailStep: (address && addressHint) || labeled,
        standaloneEmail:
            emailLabel &&
            ((address && (!hint || /^email\s+webauthn$/i.test(hint))) || (text && emailToken && name !== "username")),
        loginAddress: [name, id].some((part) => /^login[-_]?email$/i.test(part)),
    };
}

export type EmailContext = {
    action: "advance" | "continue-with-email" | "joint" | "email-with-sso" | "sign-in";
    titles: string[];
    back: string;
};

export type LoginFacts = {
    purpose: string;
    names: string;
    action: string;
    first: ReturnType<typeof identifier>;
    paired: boolean;
    hasInactiveExtras: boolean;
    auxiliary: boolean;
    helper: boolean;
    form?: { heading: string; submitName: string; context?: EmailContext };
    standaloneLogin: boolean;
};

export type Rejection = {
    reason:
        | "new-password"
        | "ambiguous-fields"
        | "different-roots"
        | "other-purpose"
        | "unconfirmed-helper"
        | "no-login-evidence";
};

type Recognition = { step: LoginStep; isolated: boolean } | Rejection;

// A shared form ID alone cannot distinguish the two modes. Require
// an explicit sign-in submitter and no conflicting form heading.
export function signInAction(text: string, headings?: string[]) {
    return /^(?:log|sign)[ _-]?in$/i.test(text) && !!headings && !headings.some((title) => conflicts(title, false));
}

export function formPurpose(id: string, pairedSignIn: boolean) {
    return pairedSignIn && /^(?:sign[-_]?up[-_]?(?:sign|log)[-_]?in|(?:sign|log)[-_]?in[-_]?sign[-_]?up)$/i.test(id)
        ? ""
        : id;
}

// On an explicit login, an origin parameter describes where the visit
// started. Keep its value and all routing signals, including mode=signup.
// Destination validation and write-time checks always use the original URL.
export function actionPurpose(action: string, explicitLogin: boolean) {
    if (!explicitLogin) return action;
    const route = action.split("#", 1)[0];
    const query = route.indexOf("?");
    if (query < 0 || !/(?:^|[\/_-])(?:log|sign)[_-]?in\/?$/i.test(route.slice(0, query))) return action;
    return (
        route.slice(0, query + 1) +
        route.slice(query + 1).replace(/(^|&)sign[-_]?up[-_]?origin=/gi, "$1=") +
        action.slice(route.length)
    );
}

// Stop at the nearest heading, provider group or conflicting action.
export function standaloneLogin(labels: string[], titles: string[], loginAddress: boolean, unmarked: boolean) {
    if ([...labels, ...titles].some((text) => conflicts(text, true))) return false;
    if (unmarked) {
        if (!titles.length) return;
        return (
            titles.some((title) => /^(?:sign|log) in with e-?mail$/i.test(title)) &&
            labels.some((label) => /^continue$/i.test(label))
        );
    }
    const action = emailAction(labels, true);
    if (!action) return;
    if (titles.some((text) => loginPrompt(text, true))) return true;
    if (
        labels.some((text) => /^continue$/i.test(text)) &&
        labels.some((text) => /^(?:continue|sign in) with \S/i.test(text))
    )
        return true;
    if (titles.length) return loginAddress && titles.some((text) => /^welcome (?:to|back)\b/i.test(text));
}

// Only an email-only step can use a joint sign-in/registration prompt.
// A separate registration action still conflicts with a sign-in prompt.
function jointLogin(text: string) {
    return (
        jointPhrase.test(text) &&
        !registration.test(text.replace(jointPhrase, "")) &&
        !unrelated.test(text) &&
        !otherPurpose.test(text)
    );
}

export function loginPrompt(text: string, emailOnly: boolean) {
    return signIn.test(text) || (emailOnly && jointLogin(text));
}

function conflicts(text: string, emailOnly: boolean) {
    return (
        otherPurpose.test(text) || unrelated.test(text) || (registration.test(text) && !(emailOnly && jointLogin(text)))
    );
}

export function emailAction(actions: string[], emailOnly: boolean): EmailContext["action"] | undefined {
    if (actions.some((text) => conflicts(text, emailOnly))) return;
    if (emailOnly && actions.some(jointLogin)) return "joint";
    if (actions.some((text) => /^continue with e-?mail$/i.test(text))) {
        return emailOnly && actions.some((text) => /^(?:sign|log) in with sso$/i.test(text))
            ? "email-with-sso"
            : "continue-with-email";
    }
    if (actions.some((text) => advance.test(text) || (emailOnly && /^weiter$/i.test(text)))) return "advance";
}

function emailFirst({ action, titles, back }: EmailContext, emailOnly: boolean) {
    if (titles.some((text) => conflicts(text, emailOnly))) return false;
    if (
        action === "joint" ||
        action === "email-with-sso" ||
        action === "sign-in" ||
        titles.some((text) => loginPrompt(text, emailOnly))
    )
        return true;
    return (
        action === "continue-with-email" &&
        titles.some((text) => email.test(text)) &&
        /^back to (?:login|sign in)$/i.test(back)
    );
}

function formIntent({ purpose, names, action, first, paired, hasInactiveExtras, form, standaloneLogin }: LoginFacts) {
    const intent = [purpose, names, action].join(" ");
    if (otherPurpose.test(intent) || registration.test(purpose)) return;
    const single = !paired && first.type !== "password";
    const combined =
        single &&
        first.emailOnly &&
        form?.context?.action === "joint" &&
        jointLogin(action) &&
        !registration.test(names);
    if (registration.test(names) || registration.test(action)) {
        if (!combined && !(single && first.explicitUsername && signIn.test(action))) return;
    }
    if ((combined || hasInactiveExtras) && unrelated.test(intent)) return;
    if (!single || first.explicitUsername) return { identifier: single };
    const login = /sign[ _-]?in|log[ _-]?in/i.test(intent);
    const emailLogin = login && first.type === "email";
    if (!form) return { identifier: emailLogin || (standaloneLogin && !unrelated.test(intent)) };

    const { heading, submitName, context } = form;
    if (
        otherPurpose.test(heading) ||
        (registration.test(heading) && !loginPrompt(heading, first.emailOnly) && !combined)
    )
        return;
    const username = first.labeledUsername && /^sign[ _-]?in$/i.test(submitName) && /^next$/i.test(action);
    const contact = first.contact && (signIn.test(heading) || login) && /^continue\b/i.test(action);
    const firstStep = !!context && !unrelated.test(intent) && emailFirst(context, first.emailOnly);
    if (combined && !firstStep) return;
    return {
        identifier: emailLogin || username || contact || (first.address && login) || firstStep,
        firstStep,
    };
}

// A hidden helper may explain a single identifier. It is never a fill target.
export function classifyLogin(facts: LoginFacts): Recognition {
    const { first, paired, auxiliary, helper } = facts;
    if (auxiliary && (paired || !first.emailOnly || (!helper && first.type !== "text")))
        return { reason: "ambiguous-fields" };
    const intent = formIntent(facts);
    if (!intent) return { reason: "other-purpose" };
    if (helper && !first.account && !(first.emailOnly && intent.firstStep)) return { reason: "unconfirmed-helper" };
    if (paired) return { step: "login", isolated: false };
    const tokens = first.hint.toLowerCase().split(/\s+/);
    if (tokens.includes("one-time-code")) return { step: "totp", isolated: false };
    if (tokens.includes("current-password")) return { step: "password", isolated: false };
    if (!helper && !tokens.includes("username") && !intent.identifier) return { reason: "no-login-evidence" };
    return { step: first.emailOnly ? "email" : "username", isolated: first.emailOnly || !first.account };
}
