import type { LoginAction } from "@padloc/core/src/autofill";

export const fillPort = "padloc-fill:";
export const lifetime = 30000;
export type Role = "password" | "username" | "totp";
export type LoginStep = LoginAction | "email";
export type Values = Partial<Record<Role, string>>;
export type Outcome = "filled" | "changed" | "partial";

// Only a single email address can be offered for a methodless email step.
// Check in both the picker and the document, without importing vault code there.
export function isLoginEmail(value: string | undefined) {
    return (
        typeof value === "string" &&
        /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(
            value
        )
    );
}

export const framePort = "padloc-inline-picker";
export const framePath = "inline.html";
export const pickerPort = "padloc-login-picker";
export const sidebarPort = "padloc-sidebar-picker";
export const fieldPort = "padloc-sidebar-field";
export const sidebarPath = "sidebar.html";
export interface FieldFocus {
    token: string;
    action: LoginStep;
    focused: Role;
}
export function isFieldFocus(data: unknown): data is FieldFocus {
    const field = data as Partial<FieldFocus> | null;
    if (!field || typeof field.token !== "string" || !field.token || !field.action) return false;
    switch (field.focused) {
        case "username":
            return ["username", "email", "login"].includes(field.action);
        case "password":
            return ["password", "login"].includes(field.action);
        case "totp":
            return field.action === "totp";
        default:
            return false;
    }
}
export interface FocusCheck {
    focusToken: string;
}

export interface FieldChoice {
    id: string;
    label: string;
    action: Role;
}
export interface Choice {
    id: string;
    name: string;
    description: string;
    fields?: FieldChoice[];
    action: LoginAction | "passkey";
}
export interface Suggestions {
    origin: string;
    action: LoginStep;
    choices: Choice[];
    inline?: boolean;
    hasPasskey?: boolean;
    locale?: string;
    expires?: number;
}
