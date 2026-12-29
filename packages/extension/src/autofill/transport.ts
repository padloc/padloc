import { popupFocused } from "../popup-focus";
import {
    ceremonyTimeout,
    AssertionResponse,
    passkeyDemoOrigin,
    isPasskeyRequest,
    passkeyOrigin,
    PasskeyRequest,
    relyingParty,
} from "../passkeys/protocol";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { fillPort, lifetime, LoginFrame, LoginStep, Outcome, Role, Values } from "./protocol";
import type { LoginAction } from "@padloc/core/src/autofill";
import { pickerOrigin } from "./options";
import { children, documentTarget, verifyFrame, verifyTopNavigation } from "./frame-navigation";
import { sameFrame } from "./frames";

export class FillTransport {
    async discover(tab: Tabs.Tab) {
        if (tab.windowId === undefined) return;
        const generation = this.generation(tab.windowId);
        const top = await this.prepare(tab);
        if (top?.focused || this.generations.get(tab.windowId) !== generation) return top;
        const frames = await children(tab);
        if (!frames.length || frames.length > 8 || this.generations.get(tab.windowId) !== generation) return top;
        const sessions = [top, ...(await Promise.all(frames.map((frame) => this.prepare(tab, { frame }))))].filter(
            (s): s is FillSession => !!s?.active
        );
        const focused = sessions.filter((session) => session.focused);
        const candidates = focused.length ? focused : sessions;
        const selected =
            this.generations.get(tab.windowId) === generation && candidates.length === 1 ? candidates[0] : undefined;
        for (const session of sessions) if (session !== selected) session.close();
        return selected;
    }
    private probes = new Map<string, { windowId: number; finish: (port?: Runtime.Port) => void }>();
    private generations = new Map<number, symbol>();
    private sessions = new Set<FillSession>();

    private generation(windowId: number) {
        const token = this.generations.get(windowId) ?? Symbol();
        this.generations.set(windowId, token);
        return token;
    }

    connect(port: Runtime.Port) {
        if (!port.name.startsWith(fillPort)) return;
        const accept = this.probes.get(port.name);
        if (accept) accept.finish(port);
        else port.disconnect();
    }

    cancel(windowId?: number) {
        if (windowId === undefined) this.generations.clear();
        else this.generations.delete(windowId);
        for (const probe of this.probes.values())
            if (windowId === undefined || probe.windowId === windowId) probe.finish();
        for (const session of this.sessions)
            if (windowId === undefined || session.windowId === windowId) session.close();
    }

    async prepare(
        tab: Tabs.Tab,
        options: {
            frame?: LoginFrame;
            role?: Role;
            sidebarToken?: string;
            shortcutToken?: string;
            inline?: { token: string; documentId: string };
        } = {}
    ) {
        const { frame, role, sidebarToken, shortcutToken, inline } = options;
        const { id, url, windowId } = tab;
        if (windowId === undefined || id === undefined || !url || !tab.active) return;
        const origin = pickerOrigin(url);
        const demo = !!passkeyDemoOrigin(url);
        if (!origin || (demo && (role || shortcutToken))) return;
        const generation = this.generation(windowId);
        if (frame && (role || shortcutToken || demo || !(await children(tab)).some((f) => sameFrame(f, frame)))) return;
        if (this.generations.get(windowId) !== generation) return;
        const token = crypto.randomUUID();
        const name = fillPort + token;
        return new Promise<FillSession | undefined>((resolve) => {
            const timer = setTimeout(() => finish(), 1500);
            const finish = (port?: Runtime.Port) => {
                if (!this.probes.delete(name)) return;
                clearTimeout(timer);
                const sender = port?.sender as
                    | (Runtime.MessageSender & { documentId?: string; documentLifecycle?: string; origin?: string })
                    | undefined;
                if (
                    !port ||
                    sender?.id !== browser.runtime.id ||
                    sender.tab?.id !== id ||
                    sender.tab.windowId !== windowId ||
                    sender.frameId !== (frame?.frameId ?? 0) ||
                    (frame &&
                        (sender.url !== frame.url ||
                            sender.documentId !== frame.documentId ||
                            sender.tab.url !== url ||
                            sender.documentLifecycle !== "active")) ||
                    (inline && sender.documentId !== inline.documentId) ||
                    sender.origin !== (frame?.origin ?? origin) ||
                    (sender.documentLifecycle !== undefined && sender.documentLifecycle !== "active")
                ) {
                    port?.disconnect();
                    resolve(undefined);
                    return;
                }
                const handshake = setTimeout(() => {
                    port.disconnect();
                    resolve(undefined);
                }, 1000);
                const ready = async (message: unknown) => {
                    clearTimeout(handshake);
                    port.onMessage.removeListener(ready);
                    const { action, documentUrl } = (message ?? {}) as { action?: LoginStep; documentUrl?: string };
                    if (
                        documentUrl !== (frame?.url ?? url) ||
                        (!frame && sender.url !== url && !(await verifyTopNavigation(sender, url))) ||
                        (frame && !(await verifyFrame(id, url, frame, token))) ||
                        this.generations.get(windowId) !== generation ||
                        !action ||
                        !["login", "username", "email", "password", "totp"].includes(action) ||
                        (role && role !== action)
                    ) {
                        port.disconnect();
                        resolve(undefined);
                        return;
                    }
                    const raw = (message as { request?: unknown }).request;
                    const request =
                        !frame &&
                        !role &&
                        (action === "login" || action === "username" || action === "email") &&
                        isPasskeyRequest(raw) &&
                        raw.operation === "get" &&
                        passkeyOrigin(sender, process.env.PL_EXTENSION_BROWSER) === origin &&
                        relyingParty(origin, raw.rpId)
                            ? raw
                            : undefined;
                    const { focused, allowText } = message as { focused?: Role; allowText?: boolean };
                    if (
                        demo &&
                        (allowText ||
                            (action === "totp"
                                ? focused !== undefined && focused !== "totp"
                                : action !== "login" ||
                                  (focused !== undefined && focused !== "username" && focused !== "password")))
                    ) {
                        port.disconnect();
                        resolve(undefined);
                        return;
                    }
                    const session = new FillSession(
                        port,
                        id,
                        windowId,
                        url,
                        origin,
                        action,
                        request,
                        focused,
                        !frame && focused === "username" && allowText === true,
                        frame,
                        token,
                        () => this.sessions.delete(session)
                    );
                    this.sessions.add(session);
                    resolve(session);
                };
                port.onMessage.addListener(ready);
            };
            this.probes.set(name, { windowId, finish });
            // This probe has no secrets. Only the responding document's own port
            // can receive values, even if a navigation reuses the same frame ID.
            void browser.tabs
                .sendMessage(
                    id,
                    { type: "prepareFill", token, role, sidebarToken, shortcutToken, inlineToken: inline?.token },
                    frame ? documentTarget(frame) : { frameId: 0 }
                )
                .then(
                    (ok) => {
                        if (!ok) finish();
                    },
                    () => finish()
                );
        });
    }
}

export class FillSession {
    private expires = Date.now() + lifetime;
    private timer = setTimeout(() => this.close(), lifetime);
    private closed = false;
    private handoff?: (ok: boolean) => void;
    private controller?: AbortController;
    get verifying() {
        return !!this.controller;
    }

    releasePicker() {
        if (!this.verifying) this.close();
    }

    async beginVerification(picker?: Runtime.Port) {
        if (
            this.request?.userVerification !== "required" ||
            this.verifying ||
            !(await this.hasFocus(picker)) ||
            !this.active
        )
            return;
        const accepted = await new Promise<boolean>((resolve) => {
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.close(), 1500);
            this.handoff = resolve;
            this.port.postMessage({ verifyPasskey: true });
        });
        if (!accepted || !this.active) return;
        this.controller = new AbortController();
        clearTimeout(this.timer);
        this.expires = Date.now() + ceremonyTimeout;
        this.timer = setTimeout(() => this.close(), ceremonyTimeout);
        return this.controller.signal;
    }
    onClose?: () => void;
    private result?: (outcome: Outcome) => void;
    constructor(
        private port: Runtime.Port,
        readonly tabId: number,
        readonly windowId: number,
        private url: string,
        readonly origin: string,
        readonly action: LoginStep,
        readonly request: Extract<PasskeyRequest, { operation: "get" }> | undefined,
        readonly focused: Role | undefined,
        readonly allowText: boolean,
        readonly frame: LoginFrame | undefined,
        private token: string,
        private remove: () => void
    ) {
        port.onDisconnect.addListener(() => this.close());
        port.onMessage.addListener((value) => {
            if (this.handoff && value === "verificationReady") {
                this.handoff(true);
                this.handoff = undefined;
                return;
            }
            if (value === "filled" || value === "partial") this.result?.(value);
            this.close();
        });
    }

    get active() {
        return !this.closed && Date.now() < this.expires;
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.handoff?.(false);
        this.controller?.abort();
        clearTimeout(this.timer);
        this.remove();
        this.onClose?.();
        this.result?.("changed");
        this.port.disconnect();
    }

    preview(role: LoginAction | null) {
        if (this.active && !this.result) this.port.postMessage({ preview: role });
    }

    private async hasFocus(picker?: Runtime.Port) {
        if ((await browser.windows.get(this.windowId)).focused) return true;
        return this.active && popupFocused(browser, this.windowId, picker);
    }

    async deliver(
        payload:
            | { values: Values; only?: "username" | "password"; manualText?: boolean }
            | { assertion: AssertionResponse },
        unlockExpires: number | null,
        authorized: () => boolean,
        picker?: Runtime.Port
    ): Promise<Outcome> {
        try {
            // Include focus and tab checks in the delivery deadline. A suspended
            // worker must not resume with a stale focus acknowledgement.
            const expires = Math.min(this.expires, unlockExpires ?? Infinity, Date.now() + 1500);
            if (
                this.frame &&
                ("assertion" in payload ||
                    payload.manualText ||
                    !(await verifyFrame(this.tabId, this.url, this.frame, this.token)))
            )
                return "changed";
            if (!(await this.hasFocus(picker))) return "changed";
            const tab = await browser.tabs.get(this.tabId);
            if (
                this.closed ||
                this.result ||
                !tab.active ||
                tab.windowId !== this.windowId ||
                tab.url !== this.url ||
                Date.now() >= expires ||
                !authorized()
            )
                return "changed";
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.close(), 1500);
            return await new Promise<Outcome>((resolve) => {
                this.result = resolve;
                this.port.postMessage({ ...payload, expires });
            });
        } finally {
            this.close();
        }
    }
}
