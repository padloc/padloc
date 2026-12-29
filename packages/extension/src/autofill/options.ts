import { passkeyDemoOrigin } from "../passkeys/protocol";
import {
    loginOptions as webOptions,
    loginIdentifiers,
    loginOrigin,
    matchesLogin,
    type LoginOption as Option,
    type LoginStep,
} from "@padloc/core/src/autofill";
import { FieldType, VaultItem } from "@padloc/core/src/item";
export type { LoginOption as Option } from "@padloc/core/src/autofill";

// Browser tabs must supply a real URL. Bare hostnames are only for saved fields.
export function pickerOrigin(url: string) {
    return url.startsWith("https://") ? loginOrigin(url) : passkeyDemoOrigin(url);
}

// Only the local experiment can match Harbor. Keep HTTP out of the
// shared origin matcher. Only allow the public demo key for the code step.
export const demoKey = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
export function matchesItem(item: VaultItem, origin: string) {
    return passkeyDemoOrigin(origin) === origin
        ? item.fields.some(
              (field) => field.type === FieldType.Url && (field.value === origin || field.value === origin + "/")
          )
        : matchesLogin(item, origin);
}

function demoOptions(item: VaultItem, step: LoginStep): Option[] {
    if (step === "totp") {
        const index = item.fields.findIndex(
            (field) => field.type === FieldType.Totp && field.value.toUpperCase() === demoKey
        );
        if (index < 0) return [];
        const totp = item.fields[index];
        return [{ action: "totp", index, totp }];
    }
    if (step !== "login") return [];
    const usernames = loginIdentifiers(item);
    const passwords = item.fields.filter((field) => field.type === FieldType.Password && field.value);
    if (usernames.length !== 1 || passwords.length !== 1) return [];
    const [username] = usernames;
    const [password] = passwords;
    return [
        { action: "login", username, password },
        { action: "username", username, index: item.fields.indexOf(username) },
        { action: "password", username, password, index: item.fields.indexOf(password) },
    ];
}

export function loginOptions(item: VaultItem, origin: string, step: LoginStep, allowText = false): Option[] {
    if (passkeyDemoOrigin(origin) !== origin) return webOptions(item, origin, step, allowText);
    return !allowText && matchesItem(item, origin) ? demoOptions(item, step) : [];
}
