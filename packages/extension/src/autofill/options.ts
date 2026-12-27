import { passkeyDemoOrigin } from "../passkeys/protocol";
import { loginFields, loginIdentifiers, matchesLogin } from "@padloc/core/src/autofill";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { isLoginEmail, LoginStep, Role } from "./protocol";

export function manualRole(type: FieldType): Role | undefined {
    if (type === FieldType.Email || type === FieldType.Username) return "username";
    if (type === FieldType.Password) return "password";
    if (type === FieldType.Totp) return "totp";
}

// Worker-only references. Never serialize a Field to either picker.
export interface Option {
    action: Role | "login";
    username?: Field;
    password?: Field;
    totp?: Field;
    index?: number;
    manualText?: boolean;
    label?: string;
}

// Only the local experiment can match Harbor. Keep HTTP out of the
// shared origin matcher and require a complete, unambiguous test login.
function demoOptions(item: VaultItem, origin: string): Option[] {
    if (
        !item.fields.some(
            (field) => field.type === FieldType.Url && (field.value === origin || field.value === origin + "/")
        )
    )
        return [];
    const usernames = loginIdentifiers(item);
    const passwords = item.fields.filter((field) => field.type === FieldType.Password && field.value);
    if (usernames.length !== 1 || passwords.length !== 1) return [];
    const [username] = usernames;
    const [password] = passwords;
    return [
        { action: "login", username, password },
        {
            action: "username",
            username,
            index: item.fields.indexOf(username),
            label: username.name || username.def.name,
        },
        {
            action: "password",
            username,
            password,
            index: item.fields.indexOf(password),
            label: password.name || password.def.name,
        },
    ];
}

export function loginOptions(item: VaultItem, origin: string, step: LoginStep, allowText = false): Option[] {
    if (step === "login" && !allowText && passkeyDemoOrigin(origin) === origin) return demoOptions(item, origin);
    if (!matchesLogin(item, origin)) return [];
    const options: Option[] = [];
    if (step === "login") {
        const pair = loginFields(item, origin, step);
        if (pair?.action === "login")
            options.push({ action: "login", username: pair.username, password: pair.password });
    }
    const identifiers = loginIdentifiers(item);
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
        const label =
            field.name ||
            (action === "username" ? $l("Username") : action === "password" ? $l("Password") : $l("One-Time Password"));
        options.push({
            action,
            index,
            label,
            username: action === "username" ? field : identifiers.length === 1 ? identifiers[0] : undefined,
            password: action === "password" ? field : undefined,
            totp: action === "totp" ? field : undefined,
        });
    });
    return options;
}
