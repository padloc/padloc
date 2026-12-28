import { ceremonyTimeout } from "./protocol";
import type browser from "webextension-polyfill";
import type { Runtime } from "webextension-polyfill";
import type { PasskeyVerificationMode } from "@padloc/core/src/platform";
import type { Account } from "@padloc/core/src/account";
import { bytesToBase64 } from "@padloc/core/src/encoding";
import { checkPassword, checkDevice, registerLocal } from "./verification";
import { verificationPort, verificationPath, VerificationPrompt } from "./verification-protocol";
import { VerificationStore, verificationRp } from "./verification-store";

export type VerifyRequest = {
    port?: Runtime.Port;
    tabId: number;
    origin: string;
    operation: "create" | "get";
    userName?: string;
    unlockId: string;
    signal: AbortSignal;
};

// No web-accessible pages, content scripts or arbitrary extension tabs can answer a challenge.
// The worker retains the intent and verifies the response. No reusable authorization is issued.
export class LocalVerification {
    private pending?: { accept: (port: Runtime.Port) => void; cancel: () => void };
    constructor(
        private api: typeof browser,
        private current: (unlockId: string) => Promise<Account | undefined>,
        private safariEnrolled: () => boolean = () => false
    ) {}

    connect(port: Runtime.Port) {
        if (!port.name.startsWith(verificationPort)) return;
        if (!this.pending) port.disconnect();
        else this.pending.accept(port);
    }

    cancel() {
        this.pending?.cancel();
    }

    private get origin() {
        if (process.env.PL_EXTENSION_BROWSER === "firefox") return process.env.PL_FIREFOX_VERIFICATION_ORIGIN!;
        const root = new URL(this.api.runtime.getURL("/"));
        return root.protocol + "//" + root.host;
    }

    async usesSession(account: Account) {
        return (
            (await new VerificationStore(this.api.storage.local).mode(account, this.origin, this.safariEnrolled())) ===
            "session"
        );
    }

    async request(
        request:
            | VerifyRequest
            | { unlockId: string; accountId: string; port: Runtime.Port; mode: PasskeyVerificationMode }
    ) {
        const { unlockId } = request;
        const intent = "origin" in request ? request : undefined;
        const change = "mode" in request ? request.mode : undefined;
        const account = await this.current(unlockId);
        if (!account || ("accountId" in request && account.id !== request.accountId)) return false;
        const store = new VerificationStore(this.api.storage.local);
        const origin = this.origin;
        const record = await store.read(account, origin, this.safariEnrolled()).catch(() => null);
        // Even a session-only policy requires a fresh password to change settings.
        const device = record === "session" ? null : record;
        if (intent?.signal.aborted || account.locked || this.pending) return false;
        const api = this.api;
        const token = crypto.randomUUID();
        const path = verificationPath(token);
        const safari = process.env.PL_EXTENSION_BROWSER === "safari";
        const expires = Date.now() + ceremonyTimeout;
        const enrollmentRp = process.env.PL_EXTENSION_BROWSER === "chromium" ? origin : verificationRp();
        const challenge = {
            expectedOrigin: origin,
            // Imported credentials retain their original RP while new credentials use this extension.
            expectedRPID: device && device !== "safari" ? device.rpId : enrollmentRp,
            expectedChallenge: "",
        };
        let stage: VerificationPrompt["stage"] = "verify";
        let busy = false;
        let port: Runtime.Port | undefined;

        let ended = false;
        let finish!: (ok: boolean) => void;
        const result = new Promise<boolean>((resolve) => {
            finish = (ok) => {
                if (!ended) {
                    ended = true;
                    resolve(ok);
                }
            };
        });
        const cancel = () => finish(false);
        const timer = setTimeout(cancel, ceremonyTimeout);
        let connectTimer: ReturnType<typeof setTimeout> | undefined;
        const live = async () => {
            const active = await this.current(unlockId);
            return !ended && !intent?.signal.aborted && Date.now() < expires && active?.id === account.id
                ? active
                : undefined;
        };
        const send = (error = false) => {
            if (ended) return;
            challenge.expectedChallenge = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
            port!.postMessage({
                verification: {
                    origin: intent?.origin,
                    operation: intent?.operation,
                    userName: intent?.userName,
                    deviceId: (device && (device === "safari" ? device : device.id)) || undefined,
                    stage,
                    change,
                    error,
                    rpId: challenge.expectedRPID,
                    challenge: challenge.expectedChallenge,
                } satisfies VerificationPrompt,
            });
        };
        // A successful check authorizes only the previously selected operation.
        const authenticated = async () => {
            const user = await live();
            if (!user) return cancel();
            if (intent) return finish(true);
            if (change === "password" || change === "session") {
                await store.save(user, change === "session" ? "session" : null);
                return finish(true);
            }
            if (change !== "biometric") return cancel();
            stage = "enroll";
            challenge.expectedRPID = enrollmentRp;
            send();
        };
        const handle = async (message: any) => {
            const active = await live();
            if (!active) return cancel();
            if (stage === "verify" && message.action === "password" && typeof message.password === "string") {
                if (!(await checkPassword(active, message.password))) return send(true);
                return authenticated();
            }
            if (message.action !== "device" || (stage === "verify" && !device)) return cancel();
            if (safari) {
                const native = (await api.runtime.sendNativeMessage("app.padloc.safari", {
                    version: 1,
                    operation: "verify",
                })) as { verified?: boolean };
                if (native?.verified !== true) return send(true);
                if (stage === "verify") return authenticated();
                const user = await live();
                if (!user) return cancel();
                await store.save(user, "safari");
            } else if (stage === "enroll") {
                const enrollment = await registerLocal(challenge, message.response);
                const user = await live();
                if (!user) return cancel();
                await store.save(user, enrollment);
            } else {
                if (!device || device === "safari" || !(await checkDevice(challenge, device, message.response)))
                    return send(true);
                return authenticated();
            }
            finish(!!(await live()));
        };
        const receive = (message: unknown) => {
            if (ended || busy || !message || typeof message !== "object" || !("verificationReply" in message)) return;
            const reply = message.verificationReply;
            if (!reply || typeof reply !== "object") return cancel();
            busy = true;
            void handle(reply)
                .catch(() => {
                    if (!ended) send(true);
                })
                .finally(() => {
                    busy = false;
                })
                .catch(cancel);
        };
        const bind = (view: Runtime.Port) => {
            clearTimeout(connectTimer);
            port = view;
            view.onDisconnect.addListener(cancel);
            view.onMessage.addListener(receive);
            send();
        };
        // Only the inline picker needs to summon a trusted extension view. A
        // regular approval or list already has an authenticated private port.
        const accept = (view: Runtime.Port) => {
            const sender = view.sender;
            if (
                ended ||
                port ||
                request.port ||
                view.name !== verificationPort + token ||
                sender?.id !== api.runtime.id ||
                sender.tab ||
                sender.url?.split("#")[0] !== api.runtime.getURL(path)
            )
                return view.disconnect();
            try {
                bind(view);
            } catch {
                cancel();
            }
        };
        this.pending = { cancel, accept };
        intent?.signal.addEventListener("abort", cancel);
        try {
            if (request.port) bind(request.port);
            else if (intent && process.env.PL_EXTENSION_INLINE_PICKER === "1") {
                const tab = await api.tabs.get(intent.tabId);
                if (
                    ended ||
                    !tab.active ||
                    tab.windowId === undefined ||
                    !tab.url ||
                    new URL(tab.url).origin !== intent.origin ||
                    !(await api.windows.get(tab.windowId)).focused
                )
                    return false;
                await api.action.setPopup({ tabId: intent.tabId, popup: path });
                try {
                    if (ended || !(await api.tabs.get(intent.tabId)).active) return false;
                    await api.action.openPopup({ windowId: tab.windowId });
                } finally {
                    await api.action.setPopup({ tabId: intent.tabId, popup: "popup.html" }).catch(() => {});
                }
                if (!port) {
                    // A popup that never connects must not block other requests.
                    connectTimer = setTimeout(cancel, 8000);
                }
            } else return false;
            return await result;
        } finally {
            cancel();
            clearTimeout(timer);
            clearTimeout(connectTimer);
            if (this.pending?.cancel === cancel) this.pending = undefined;
            intent?.signal.removeEventListener("abort", cancel);
            if (port) {
                port.onMessage.removeListener(receive);
                port.onDisconnect.removeListener(cancel);
                if (!request.port) port.disconnect();
            }
        }
    }
}
