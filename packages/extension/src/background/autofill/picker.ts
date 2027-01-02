import { preferences } from "../../lib/preferences";
import browser, { Runtime } from "webextension-polyfill";
import { pickerOrigin } from "../../lib/autofill/options";
import { isValidUnlockState } from "../unlock-state";
import { FillSession } from "./transport";
import {
    framePort,
    pickerPort,
    sidebarPort,
    sidebarPath,
    FieldFocus,
    isFieldFocus,
    isPreviewRole,
    Suggestions,
} from "../../lib/autofill/protocol";
import { sameFrame } from "../../lib/autofill/frames";
import { children } from "../../lib/autofill/frame-navigation";
import { LoginActions, finishChoice, type ChoiceResult, type Candidate } from "./login-actions";
import { InlinePicker } from "./inline-picker";

function selection(value: unknown, refs: Map<string, Candidate>) {
    if (typeof value === "string") return { ref: refs.get(value) };
    if (
        value &&
        typeof value === "object" &&
        "id" in value &&
        typeof value.id === "string" &&
        "approval" in value &&
        (value.approval === "once" || value.approval === "always")
    )
        return { ref: refs.get(value.id), approval: value.approval };
    return {};
}

// The popup holds a prepared target. The sidebar must obtain a fresh
// session from its document token when the user actually chooses an action.
export class LoginPicker {
    readonly inline = new InlinePicker(this.actions);
    constructor(readonly actions: LoginActions) {}

    cancel(windowId?: number) {
        this.inline.cancel(windowId);
        this.actions.transport.cancel(windowId);
    }
    connect(port: Runtime.Port) {
        if (process.env.PL_EXTENSION_INLINE_PICKER === "1" && port.name === framePort) return this.inline.connect(port);
        if (port.name === sidebarPort) return this.connectSidebar(port);
        if (port.name !== pickerPort) return;
        const sender = port.sender;
        if (
            sender?.id !== browser.runtime.id ||
            sender.tab ||
            sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html")
        ) {
            port.disconnect();
            return;
        }
        let closed = false;
        let session: FillSession | undefined;
        const close = () => {
            closed = true;
            session?.close();
        };
        port.onDisconnect.addListener(close);
        const start = (data: any) => {
            port.onMessage.removeListener(start);
            void this.actions
                .run(async () => {
                    const unlock = await this.actions.restore();
                    if (!unlock || unlock.unlockId !== data?.unlockId || closed) return;
                    const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
                    if (!tab || tab.id !== data.tabId || tab.url !== data.url) return;
                    session = await this.actions.transport.discover(tab);
                    if (!session || closed) {
                        session?.close();
                        return;
                    }
                    const target = session;
                    const unlockId = unlock.unlockId;
                    const refs = this.actions.candidates(
                        target,
                        target.allowText,
                        preferences.current.extensionAutofillFromApp
                    );
                    if (!refs.size) {
                        target.close();
                        port.postMessage({ origin: target.origin, action: target.action, bindings: [] });
                        return true;
                    }
                    const roles = new Set(Array.from(refs.values(), (ref) => ref.action));
                    let generation = 0;
                    const choose = (id: unknown) => {
                        const version = ++generation;
                        if (id && typeof id === "object" && "preview" in id) {
                            const role = id.preview;
                            if (role === null) return target.preview(null);
                            if (
                                !isPreviewRole(role) ||
                                !roles.has(role) ||
                                !preferences.current.extensionAutofillFromApp
                            )
                                return;
                            void this.actions
                                .run(async () => {
                                    if (closed || version !== generation || !target.active) return;
                                    const state = await this.actions.restore();
                                    if (state?.unlockId !== unlockId) return;
                                    const active = await browser.tabs.get(target.tabId);
                                    if (
                                        !closed &&
                                        version === generation &&
                                        preferences.current.extensionAutofillFromApp &&
                                        isValidUnlockState(state, this.actions.app.account?.id) &&
                                        active.active &&
                                        active.windowId === tab.windowId &&
                                        active.url === tab.url
                                    )
                                        target.preview(role);
                                })
                                .catch(() => {});
                            return;
                        }
                        port.onMessage.removeListener(choose);
                        const { ref: selected, approval } = selection(id, refs);
                        void this.actions
                            .run(
                                async (): Promise<ChoiceResult> =>
                                    selected && !closed && target.active
                                        ? this.actions.choose(target, unlockId, selected, port, approval)
                                        : "changed"
                            )
                            .then(finishChoice)
                            .catch(() => "changed")
                            .then((result) => {
                                if (!closed) port.postMessage({ result });
                            })
                            .finally(close);
                    };
                    port.onMessage.addListener(choose);
                    const suggestions: Suggestions = {
                        origin: target.origin,
                        action: target.action,
                        bindings: await this.actions.bindings(refs, target.origin, target.frame),
                        focused: target.focused,
                    };
                    port.postMessage(suggestions);
                    return true;
                })
                .catch(() => false)
                .then((shown) => {
                    if (!shown) {
                        close();
                        port.disconnect();
                    }
                });
        };
        port.onMessage.addListener(start);
    }

    // A sidebar can stay open indefinitely. Display safe metadata now and
    // prepare a fresh, document-bound fill only on explicit selection.
    private connectSidebar(port: Runtime.Port) {
        const sender = port.sender;
        if (
            process.env.PL_EXTENSION_BROWSER === "safari" ||
            sender?.id !== browser.runtime.id ||
            sender.tab ||
            sender.url?.split("#")[0] !== browser.runtime.getURL(sidebarPath)
        ) {
            port.disconnect();
            return;
        }
        let closed = false;
        let session: FillSession | undefined;
        port.onDisconnect.addListener(() => {
            closed = true;
            session?.close();
        });
        const start = (message: unknown) => {
            const data = message as {
                tabId: number;
                windowId: number;
                url: string;
                unlockId: string;
                field: FieldFocus;
            };
            port.onMessage.removeListener(start);
            void this.actions
                .run(async () => {
                    const { tabId, windowId, url, unlockId, field } = data;
                    const origin = pickerOrigin(url);
                    if (
                        !origin ||
                        !Number.isInteger(tabId) ||
                        !Number.isInteger(windowId) ||
                        !isFieldFocus(field) ||
                        !unlockId ||
                        (await this.actions.restore())?.unlockId !== unlockId
                    )
                        return false;
                    const active = async () => {
                        const tab = await browser.tabs.get(tabId);
                        return !closed && tab.active && tab.windowId === windowId && tab.url === url ? tab : undefined;
                    };
                    const initial = await active();
                    if (!initial || (field.frame && !(await children(initial)).some((f) => sameFrame(f, field.frame!))))
                        return false;
                    const refs = this.actions.candidates(
                        { origin, action: field.action, request: field.frame ? undefined : field.request },
                        !field.frame && field.allowText === true,
                        preferences.current.extensionAutofillFromApp
                    );
                    const choose = (id: unknown) => {
                        port.onMessage.removeListener(choose);
                        void this.actions
                            .run(async (): Promise<ChoiceResult> => {
                                const { ref, approval } = selection(id, refs);
                                if (!ref || closed || (await this.actions.restore())?.unlockId !== unlockId)
                                    return "changed";
                                const tab = await active();
                                if (!tab || !(await browser.windows.get(windowId)).focused || closed) return "changed";
                                session = await this.actions.transport.prepare(tab, {
                                    sidebarToken: field.token,
                                    frame: field.frame,
                                });
                                if (closed || !session || session.origin !== origin || session.action !== field.action)
                                    return "changed";
                                if (ref.action === "passkey") {
                                    // Only the original document's freshly authenticated port may
                                    // supply the request for signing. The list is a preview only.
                                    const shown = field.request;
                                    const live = session.request;
                                    if (
                                        !shown ||
                                        !live ||
                                        shown.challenge !== live.challenge ||
                                        shown.rpId !== live.rpId ||
                                        shown.userVerification !== live.userVerification ||
                                        shown.allowCredentials.length !== live.allowCredentials.length ||
                                        shown.allowCredentials.some((id, i) => id !== live.allowCredentials[i])
                                    )
                                        return "changed";
                                }
                                return this.actions.choose(session, unlockId, ref, port, approval);
                            })
                            .then(finishChoice)
                            .catch(() => "changed")
                            .then((result) => {
                                session?.close();
                                if (!closed) port.postMessage({ result });
                            });
                    };
                    port.onMessage.addListener(choose);
                    port.postMessage({
                        origin,
                        action: field.action,
                        bindings: await this.actions.bindings(refs, origin, field.frame),
                        focused: field.focused,
                    });
                    return true;
                })
                .catch(() => false)
                .then((shown) => {
                    if (!shown && !closed) port.disconnect();
                });
        };
        port.onMessage.addListener(start);
    }
}
