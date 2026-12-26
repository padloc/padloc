import type { LoginAction } from "@padloc/core/src/autofill";

export const fillPort = "padloc-fill:";
export const lifetime = 30000;
export type Role = "password" | "username" | "totp";
export type Values = Partial<Record<Role, string>>;
export type Outcome = "filled" | "changed" | "partial";

export const pickerPort = "padloc-login-picker";
export interface FocusCheck {
    focusToken: string;
}

export interface Choice {
    id: string;
    name: string;
    description: string;
    action: LoginAction | "passkey";
}
export interface Suggestions {
    origin: string;
    action: LoginAction;
    choices: Choice[];
    inline?: boolean;
}
