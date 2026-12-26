export const fillPort = "padloc-fill:";
export const lifetime = 30000;
export type Role = "password" | "username" | "totp";
export type Values = Partial<Record<Role, string>>;
export type Outcome = "filled" | "changed" | "partial";

export const pickerPort = "padloc-login-picker";
export interface Choice {
    id: string;
    name: string;
    description: string;
    action: import("@padloc/core/src/autofill").LoginAction | "passkey";
}
export interface Suggestions {
    origin: string;
    choices: Choice[];
    inline?: boolean;
}
