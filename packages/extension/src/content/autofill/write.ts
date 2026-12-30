import { isLoginEmail } from "@padloc/core/src/login-email";
import { fieldForm } from "./form-controls";
import { fieldRejection, loginStep, resolveLogin, type Targets } from "./dom";
import type { Role, Values, Outcome } from "../../lib/autofill/protocol";

export function prepare(targets: Targets, automatic = false, anchor?: HTMLInputElement, approved?: () => boolean) {
    const fields = (Object.keys(targets) as Role[]).map((role) => {
        const input = targets[role]!;
        const form = fieldForm(input);
        return {
            role,
            input,
            form,
            action: form?.getAttribute("action"),
            method: form?.getAttribute("method"),
            type: input.type,
            name: input.name,
            hint: input.getAttribute("autocomplete"),
        };
    });
    const emailStep = automatic && fields.length === 1 && !!targets.username && loginStep(targets) === "email";
    const valid = ({ input, role, form, action, method, type, name, hint }: (typeof fields)[number]) =>
        fieldForm(input) === form &&
        form?.getAttribute("action") === action &&
        form?.getAttribute("method") === method &&
        input.type === type &&
        input.name === name &&
        input.getAttribute("autocomplete") === hint &&
        !fieldRejection(input, role, emailStep);
    if (!fields.length || !fields.every(valid)) return;
    // Keep this snapshot in the isolated document. A selection can replace
    // only the values present when the suggestion was prepared.
    const original: Values = {};
    for (const { role, input } of fields) original[role] = input.value;
    const sameGroup = (expected: Values) => {
        if (!fields.every(({ role, input }) => input.value === expected[role])) return false;
        if (!automatic) return true;
        const current = resolveLogin(anchor);
        return (
            "targets" in current &&
            emailStep === (current.step === "email") &&
            Object.keys(current.targets).length === fields.length &&
            fields.every((field) => current.targets[field.role] === field.input && valid(field))
        );
    };
    const write = (values: Values, only?: "username" | "password"): Outcome => {
        // Partial fills still bind and revalidate both original controls.
        if (
            only !== undefined &&
            ((only !== "username" && only !== "password") ||
                !automatic ||
                !targets.username ||
                !targets.password ||
                Object.keys(values).length !== 1 ||
                !values[only])
        )
            return "changed";
        if (
            targets.username &&
            !targets.password &&
            (targets.username.type === "email" || emailStep) &&
            (!isLoginEmail(values.username) || Object.keys(values).length !== 1)
        )
            return "changed";
        const selected = only ? fields.filter(({ role }) => role === only) : fields;
        const ready = (field: (typeof fields)[number]) => {
            const { role, input } = field;
            const value = values[role];
            return value && valid(field) && (input.maxLength < 0 || value.length <= input.maxLength);
        };
        const expected = { ...original };
        if (!sameGroup(expected) || !selected.every(ready)) return "changed";
        let written = false;
        for (const field of selected) {
            // A site can move a field or change focus synchronously in its
            // username input handler. Check the picker again before each write.
            if (!sameGroup(expected) || !ready(field) || (approved && !approved()))
                return written ? "partial" : "changed";
            const { input, role } = field;
            const value = values[role]!;
            if (input.value === value) continue;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            expected[role] = value;
            written = true;
            input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
            if (!input.isConnected || input.value !== value) return "partial";
        }
        return "filled";
    };
    return Object.assign(write, { unchanged: () => sameGroup(original) });
}
