import { testSite } from "./test-site";
import {
    loginOptions as webOptions,
    loginIdentifiers,
    loginOrigin,
    matchesLogin,
    type LoginOption as Option,
    type LoginStep,
} from "@padloc/core/src/credential-selection";
import type { VaultItem } from "@padloc/core/src/item";
export type { LoginOption as Option } from "@padloc/core/src/credential-selection";

// Browser tabs must supply a real URL. Bare hostnames are only for saved fields.
export function pickerOrigin(url: string) {
    return url.startsWith("https://") ? loginOrigin(url) : testSite(url)?.origin;
}

export function matchesItem(item: VaultItem, origin: string) {
    const site = testSite(origin);
    return site ? site.origin === origin && site.matches(item) : matchesLogin(item, origin);
}

export function loginOptions(item: VaultItem, origin: string, step: LoginStep, allowText = false): Option[] {
    const site = testSite(origin);
    if (!site) return webOptions(item, origin, step, allowText);
    return !allowText && site.origin === origin && site.matches(item)
        ? site.options(item, step, loginIdentifiers(item))
        : [];
}
