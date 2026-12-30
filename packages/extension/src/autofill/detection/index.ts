import type { LoginStep } from "@padloc/core/src/credential-selection";
import { classifyLogin, type Rejection } from "./intent";
import { inactiveAuxiliary, inactivePassword, localeSelector, observeLogin, readIdentifier } from "./observe";

// This is the only integration point for recognition. One synchronous group
// in, one proposal or diagnostic out. Never retain nodes between scans or
// give the detector access to credentials, extension messaging or writes.
export type Proposal =
    | Rejection
    | {
          step: LoginStep;
          first: HTMLInputElement;
          second?: HTMLInputElement;
          isolated: boolean;
      };

export function recognize(inputs: readonly HTMLInputElement[], post?: (input: HTMLInputElement) => boolean): Proposal {
    const observation = observeLogin(inputs, post);
    if ("reason" in observation) return observation;
    const match = classifyLogin(observation.facts);
    if ("reason" in match) return match;
    return { ...match, first: observation.first, second: observation.second };
}

// A single identifier may be email-only, explicitly an account, or neither.
// An inferred sign-in field never by itself permits arbitrary saved text.
export function identifierKind(input: HTMLInputElement) {
    const { emailOnly, account } = readIdentifier(input);
    return emailOnly ? "email" : account ? "account" : undefined;
}

// Single-identifier forms may contain a locale selector or a dormant
// helper. Every submit destination is still checked independently.
export function isAuxiliaryControl(el: Element, partner: HTMLInputElement) {
    return localeSelector(el) || inactivePassword(el, partner) || inactiveAuxiliary(el);
}
