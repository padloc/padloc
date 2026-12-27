export type Message =
    | { type: "loggedIn" }
    | { type: "loggedOut" }
    | { type: "locked" }
    | { type: "unlocked"; masterKey: string; accountId: string; handoffToken?: string }
    | { type: "startBiometricHandoff"; windowId: number }
    | { type: "focusBiometricHandoff" | "validateBiometricHandoff"; token: string }
    | { type: "abortBiometricHandoff"; token: string }
    | { type: "completeBiometricHandoff"; token: string; unlockId: string }
    | { type: "activity" | "validateUnlock"; unlockId: string }
    | { type: "unlockStateCleared" }
    | { type: "requestMasterKey" }
    | { type: "resolveInlineItem"; tabId: number; token: string; unlockId: string }
    | { type: "state-changed" };

export function isMessage(value: unknown): value is Message {
    if (!value || typeof value !== "object") {
        return false;
    }
    const msg = value as Record<string, unknown>;
    switch (msg.type) {
        case "unlocked":
            return (
                typeof msg.masterKey === "string" &&
                typeof msg.accountId === "string" &&
                (msg.handoffToken === undefined || typeof msg.handoffToken === "string")
            );
        case "startBiometricHandoff":
            return Number.isInteger(msg.windowId) && (msg.windowId as number) >= 0;
        case "focusBiometricHandoff":
        case "validateBiometricHandoff":
        case "abortBiometricHandoff":
            return typeof msg.token === "string";
        case "completeBiometricHandoff":
            return typeof msg.token === "string" && typeof msg.unlockId === "string";
        case "resolveInlineItem":
            return (
                Number.isInteger(msg.tabId) &&
                typeof msg.token === "string" &&
                msg.token.length === 36 &&
                typeof msg.unlockId === "string"
            );
        case "activity":
        case "validateUnlock":
            return typeof msg.unlockId === "string";
        default:
            return [
                "loggedIn",
                "loggedOut",
                "locked",
                "unlockStateCleared",
                "requestMasterKey",

                "state-changed",
            ].includes(msg.type as string);
    }
}

export interface UnlockResponse {
    id: string;
    masterKey?: string;
}
