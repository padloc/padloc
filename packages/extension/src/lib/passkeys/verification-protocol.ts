export type PasskeyVerificationMode = "session" | "biometric" | "password";
export const verificationPort = "padloc-verification:";
export const managePort = "padloc-manage-verification";
export const verificationPath = (token: string) => "popup.html?verify=" + token;
export interface VerificationMessage {
    verification: VerificationPrompt;
}
export interface VerificationPrompt {
    origin?: string;
    operation?: "create" | "get";
    userName?: string;
    deviceId?: string;
    rpId: string;
    challenge: string;
    stage: "verify" | "enroll";
    change?: PasskeyVerificationMode;
    error?: boolean;
}
