import { AssertionRequest, isPasskeyRequest } from "../passkeys/protocol";
import type { LoginAction } from "@padloc/core/src/autofill";

export const framePort = "padloc-inline-picker";
export const framePath = "inline.html";
export type InlineRow = {
    itemToken: string;
    name: string;
    icon: string;
    favicon?: string;
    methodLabel?: string;
} & (
    | { passkey: string; passkeyLabel: string; account: string }
    | {
          field: string;
          fieldLabel: string;
          fieldIcon: string;
          login?: string;
      }
);
type SidebarAction = "showSuggestions" | "createItem" | "browseItems";
export type SidebarDestination = SidebarAction | { itemToken: string };
export type SidebarNavigation = SidebarAction | { itemId: string };
export function isSidebarDestination(value: unknown): value is SidebarDestination {
    return (
        value === "showSuggestions" ||
        value === "createItem" ||
        value === "browseItems" ||
        (!!value &&
            typeof value === "object" &&
            "itemToken" in value &&
            typeof value.itemToken === "string" &&
            value.itemToken.length === 36)
    );
}
export type InlineData = {
    origin: string;
    expires: number;
    openLabel: string;
    closeLabel: string;
} & (
    | { locked: true }
    | { emptyLabel: string; createLabel: string; browseLabel: string; popup?: boolean }
    | { rows: InlineRow[]; itemsLabel: string; loginLabel: string; openPadlocLabel: string }
);
export const fillPort = "padloc-fill:";
export const lifetime = 30000;
export type Role = "password" | "username" | "totp";
export type LoginStep = LoginAction | "email";
export type Values = Partial<Record<Role, string>>;
export type Outcome = "filled" | "changed" | "partial";

export function isPreviewRole(role: unknown): role is LoginAction {
    return role === "username" || role === "password" || role === "totp" || role === "login";
}

export interface LauncherLabels {
    visibility: "always" | "focus";
    expand?: "click" | "focus";
    shortcuts: boolean;
    open: string;
    setup: string;
}

// Only a single email address can be offered for an email-only step.
// Check in both the picker and the document, without importing vault code there.
export function isLoginEmail(value: string | undefined) {
    return (
        typeof value === "string" &&
        /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(
            value
        )
    );
}

export const pickerPort = "padloc-login-picker";
export const sidebarPort = "padloc-sidebar-picker";
export const fieldPort = "padloc-sidebar-field";
export const sidebarPath = "sidebar.html";
export interface FieldFocus {
    token: string;
    action: LoginStep;
    // Omitted when the page has one unambiguous sign-in step and no input has focus.
    focused?: Role;
    allowText?: boolean;
    request?: AssertionRequest;
}
export function isFieldFocus(data: unknown): data is FieldFocus {
    const field = data as Partial<FieldFocus> | null;
    if (!field || typeof field.token !== "string" || !field.token || !field.action) return false;
    if (
        field.request !== undefined &&
        (!["login", "username", "email"].includes(field.action) ||
            !isPasskeyRequest(field.request) ||
            field.request.operation !== "get")
    )
        return false;
    if (field.allowText && (field.focused !== "username" || field.action === "email")) return false;
    switch (field.focused) {
        case undefined:
            return isPreviewRole(field.action) || field.action === "email";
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
// Only send item bindings to the unlocked popup or sidebar.
export interface ItemBinding {
    id: string;
    itemId: string;
    vaultId: string;
    updated: number;
    action: Choice["action"];
    index?: number;
    passkeyName?: string;
}

export interface Suggestions {
    bindings?: ItemBinding[];
    focused?: Role;
    origin: string;
    action: LoginStep;
    choices: Choice[];
}
