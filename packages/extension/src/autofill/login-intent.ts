import type { LoginStep } from "./protocol";

// These hints identify the purpose of a step. They never authorize a target,
// exclude a competing control or establish that a form is safe to fill.
export const usernameHint = /^(?:section-\S+\s+)?username(?:\s+webauthn)?$/i;
const emailHint = /^(?:section-\S+\s+)?email(?:\s+webauthn)?$/i;
export const signIn = /^(?:sign|log)[ _-]?in\b/i;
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
        contact,
        address: (text || address) && emailToken && emailLabel && /^e-?mail$/i.test(name),
        account:
            !multiple &&
            (address || text) &&
            (username || inferred || (name === "username" && (address ? emailToken : hint === "email" && post))),
        emailOnly: address || inferred || contact || (labeled && !named) || (text && name !== "username" && emailToken),
        emailStep: (address && addressHint) || labeled,
        providerStep: address && emailLabel && /^email\s+webauthn$/i.test(hint),
    };
}

export type EmailContext = {
    continueWithEmail: boolean;
    titles: string[];
    back: string;
};

export type LoginFacts = {
    purpose: string;
    names: string;
    action: string;
    first: ReturnType<typeof identifier>;
    paired: boolean;
    auxiliary: boolean;
    helper?: { hint: string; name: string };
    form?: { heading: string; submitName: string; context?: EmailContext };
    providers: boolean;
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

// Stop at the first positive or conflicting provider group.
export function providerChoices(labels: string[]) {
    if (labels.some((text) => otherPurpose.test(text) || registration.test(text))) return false;
    if (
        labels.some((text) => /^continue$/i.test(text)) &&
        labels.some((text) => /^(?:continue|sign in) with \S/i.test(text))
    )
        return true;
}

// Only search for a nearby prompt when there is a compatible action.
export function emailAction(actions: string[]) {
    if (!actions.some((text) => advance.test(text))) return;
    if (actions.some((text) => otherPurpose.test(text) || unrelated.test(text) || registration.test(text))) return;
    return actions.some((text) => /^continue with e-?mail$/i.test(text)) ? "continue-with-email" : "advance";
}

function emailFirst({ continueWithEmail, titles, back }: EmailContext) {
    if (
        titles.some(
            (text) =>
                otherPurpose.test(text) ||
                unrelated.test(text) ||
                (registration.test(text) && !/^log in or sign up$/i.test(text))
        )
    )
        return false;
    if (titles.some((text) => signIn.test(text))) return true;
    return continueWithEmail && titles.some((text) => email.test(text)) && /^back to (?:login|sign in)$/i.test(back);
}

function formIntent({ purpose, names, action, first, paired, form, providers }: LoginFacts) {
    const intent = [purpose, names, action].join(" ");
    if (otherPurpose.test(intent) || registration.test(purpose)) return;
    const single = !paired && first.type !== "password";
    const combined = single && first.address && /^sign up or sign in$/i.test(action) && !registration.test(names);
    if (registration.test(names) || registration.test(action)) {
        if (!combined && !(single && first.explicitUsername && signIn.test(action))) return;
    }
    if (!single || first.explicitUsername) return { identifier: single };
    const login = /sign[ _-]?in|log[ _-]?in/i.test(intent);
    const emailLogin = login && first.type === "email";
    if (!form) return { identifier: emailLogin || providers };

    const { heading, submitName, context } = form;
    if (otherPurpose.test(heading) || (registration.test(heading) && !signIn.test(heading) && !combined)) return;
    const username = first.labeledUsername && /^sign[ _-]?in$/i.test(submitName) && /^next$/i.test(action);
    const contact = first.contact && (signIn.test(heading) || login) && /^continue\b/i.test(action);
    const firstStep = !!context && !unrelated.test(intent) && emailFirst(context);
    return {
        identifier: emailLogin || username || contact || (first.address && (login || combined)) || firstStep,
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
    if (helper && !first.account) {
        const current = helper.hint === "current-password" || (!helper.hint && helper.name === "password");
        if (first.type !== "email" || !intent.firstStep || !current) return { reason: "unconfirmed-helper" };
    }
    if (paired) return { step: "login", isolated: false };
    const tokens = first.hint.toLowerCase().split(/\s+/);
    if (tokens.includes("one-time-code")) return { step: "totp", isolated: false };
    if (tokens.includes("current-password")) return { step: "password", isolated: false };
    if (!helper && !tokens.includes("username") && !intent.identifier) return { reason: "no-login-evidence" };
    return { step: first.emailOnly ? "email" : "username", isolated: first.emailOnly || !first.account };
}
