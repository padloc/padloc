import type { App } from "./app";
import { isLoginEmail } from "./login-email";
import { Field, FieldType, VaultItem } from "./item";

// Related hosts remain useful in search. Only an explicit HTTPS destination
// (or a bare host interpreted as HTTPS) can authorize a credential release.
export function loginOrigin(value: string): string | undefined {
    if (!value || /[\s\\*]/.test(value)) return;
    if (!/^https:\/\//i.test(value)) {
        if (/[/?#@]/.test(value)) return;
        value = "https://" + value;
    }
    if (!/^https:\/\/[^/@?#]+(?:[/?#]|$)/i.test(value)) return;
    try {
        const url = new URL(value);
        if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
    } catch {}
}

export function matchesLogin(item: VaultItem, origin: string) {
    return item.fields.some((field) => field.type === FieldType.Url && loginOrigin(field.value) === origin);
}

export type LoginAction = "login" | "password" | "username" | "totp";

// Prefer explicit usernames. Keep multiple candidates ambiguous so callers
// can offer individual fields without guessing which account to fill.
export function loginIdentifiers(item: VaultItem) {
    const names = item.fields.filter((field) => field.type === FieldType.Username && field.value);
    return names.length ? names : item.fields.filter((field) => field.type === FieldType.Email && field.value);
}

// A full login requires one unambiguous pair at the exact origin.
// Individual fields can still be selected explicitly without a pair.
export function loginPair(item: VaultItem, origin: string) {
    if (!matchesLogin(item, origin)) return;
    return uniquePair(item, loginIdentifiers(item));
}

function uniquePair(item: VaultItem, identifiers: Field[]) {
    const passwords = item.fields.filter((field) => field.type === FieldType.Password && field.value);
    if (identifiers.length !== 1 || passwords.length !== 1) return;
    return { username: identifiers[0], password: passwords[0] };
}

export type LoginStep = LoginAction | "email";

export function manualRole(type: FieldType): Exclude<LoginAction, "login"> | undefined {
    if (type === FieldType.Email || type === FieldType.Username) return "username";
    if (type === FieldType.Password) return "password";
    if (type === FieldType.Totp) return "totp";
}

// Contains decrypted fields. Only pass opaque references to a picker.
export interface LoginOption {
    action: LoginAction;
    username?: Field;
    password?: Field;
    totp?: Field;
    index?: number;
    manualText?: boolean;
}

export function loginOptions(item: VaultItem, origin: string, step: LoginStep, allowText = false): LoginOption[] {
    if (!matchesLogin(item, origin)) return [];
    const identifiers = loginIdentifiers(item);
    const options: LoginOption[] = [];
    if (step === "login") {
        const pair = uniquePair(item, identifiers);
        if (pair) options.push({ action: "login", ...pair });
    }

    item.fields.forEach((field, index) => {
        if (allowText && field.type === FieldType.Text && field.value && (step === "login" || step === "username")) {
            options.push({ action: "username", index, username: field, manualText: true });
            return;
        }
        const action = manualRole(field.type);
        if (!action || !field.value) return;
        if (step === "email") {
            if (action !== "username" || !isLoginEmail(field.value)) return;
        } else if (step === "login" ? action === "totp" : action !== step) return;
        options.push({
            action,
            index,
            username: action === "username" ? field : identifiers.length === 1 ? identifiers[0] : undefined,
            password: action === "password" ? field : undefined,
            totp: action === "totp" ? field : undefined,
        });
    });
    return options;
}

// Prefer an explicit username over a contact email. Never infer intent for
// free text or resolve remaining ambiguity on behalf of the user.
export function preferredLoginOptions<T extends { action: string; index?: number; manualText?: boolean }>(
    item: VaultItem,
    options: readonly T[],
    action: LoginAction | undefined
) {
    const matches = options.filter((option) => option.action === action && !option.manualText);
    if (action !== "username") return matches;
    const usernames = matches.filter(
        (option) => option.index !== undefined && item.fields[option.index]?.type === FieldType.Username
    );
    return usernames.length ? usernames : matches;
}

export function credentialVaults(app: App, write = false) {
    const account = app.account;
    if (!account || account.locked) return [];
    return app.vaults
        .filter((vault) => {
            if (vault.error) return false;
            if (vault.org) {
                const org = app.getOrg(vault.org.id);
                if (!org?.canRead(vault, account) || org.isSuspended(account)) return false;
            } else if (vault.id !== account.mainVault.id) return false;
            return !write || app.isEditable(vault);
        })
        .sort((a, b) => Number(!!a.org) - Number(!!b.org));
}
