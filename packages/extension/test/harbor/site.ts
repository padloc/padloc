// No runtime imports. This policy also runs in the isolated content script.
import type { LoginStep, LoginOption } from "@padloc/core/src/credential-selection";
import type { Field, VaultItem } from "@padloc/core/src/item";
import type { TestSite } from "../../src/lib/autofill/test-site";

const origin = "http://localhost:3219";
const demoKey = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function options(item: VaultItem, step: LoginStep, usernames: Field[]): LoginOption[] {
    if (step === "totp") {
        const index = item.fields.findIndex((field) => field.type === "totp" && field.value.toUpperCase() === demoKey);
        if (index < 0) return [];
        const totp = item.fields[index];
        return [{ action: "totp", index, totp }];
    }
    if (step !== "login") return [];
    const passwords = item.fields.filter((field) => field.type === "password" && field.value);
    if (usernames.length !== 1 || passwords.length !== 1) return [];
    const [username] = usernames;
    const [password] = passwords;
    return [
        { action: "login", username, password },
        { action: "username", username, index: item.fields.indexOf(username) },
        { action: "password", username, password, index: item.fields.indexOf(password) },
    ];
}

export const site: TestSite = {
    origin,
    options,
    matches(item) {
        return item.fields.some(
            (field) => field.type === "url" && (field.value === origin || field.value === origin + "/")
        );
    },
    acceptsSecret(secret) {
        return secret === demoKey;
    },
    allowsStep(step, focused, allowText) {
        if (allowText) return false;
        return step === "totp"
            ? focused === undefined || focused === "totp"
            : step === "login" && (focused === undefined || focused === "username" || focused === "password");
    },
    allowsFill(step, msg) {
        if (step === "login") return !!msg.assertion || (!!msg.values && !msg.values.totp);
        return (
            step === "totp" &&
            !msg.assertion &&
            !msg.only &&
            !!msg.values &&
            /^\d{6}$/.test(msg.values.totp || "") &&
            Object.keys(msg.values).length === 1
        );
    },
};
