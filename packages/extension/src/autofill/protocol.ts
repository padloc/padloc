export const fillPort = "padloc-fill:";
export const lifetime = 30000;
export type Role = "password" | "username" | "totp";
export type Values = Partial<Record<Role, string>>;
export type Outcome = "filled" | "changed" | "partial";
