import type { PasskeyProvider } from "../passkeys/provider";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import { loginOrigin } from "@padloc/core/src/autofill";
import { loginOptions, Option } from "./options";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { isValidUnlockState, UnlockState } from "../unlock-state";
import { FillSession, FillTransport } from "./transport";
import {
    Choice,
    framePath,
    framePort,
    lifetime,
    Outcome,
    pickerPort,
    sidebarPort,
    sidebarPath,
    FieldFocus,
    isFieldFocus,
    ItemBinding,
    Suggestions,
    Values,
} from "./protocol";

interface Grant {
    token: string;
    documentId: string;
    url: string;
    windowId: number;
    unlockId: string;
    until: number;
}
type Candidate = (Choice & { used: number }) &
    (
        | {
              action: "passkey";
              key: string;
              itemId: string;
              vaultId: string;
              updated: number;
          }
        | {
              action: Option["action"];
              index?: number;
              manualText?: boolean;
              itemId: string;
              vaultId: string;
              updated: number;
              revision: string;
          }
    );

// Shared access may have changed since the site menu was built. A cached
// shared vault alone cannot authorize release when the server is unreachable.
export async function refreshLoginVault(app: App, id: string) {
    const vault = passkeyVaults(app).find((v) => v.id === id);
    if (!vault) return false;
    if (!vault.org) return true;
    const refreshed = await app.syncVault({ id });
    return !!refreshed && !refreshed.error;
}

export class LoginPicker {
    constructor(
        private app: App,
        private transport: FillTransport,
        private passkeys: PasskeyProvider,
        private run: <T>(fn: () => Promise<T>) => Promise<T>,
        private restore: () => Promise<UnlockState | null>
    ) {}

    private grants = new Map<number, Grant>();

    cancel() {
        this.grants.clear();
        this.transport.cancel();
    }

    // Issued only to the isolated top-frame launcher. Never put this token in
    // the page, the iframe URL, or a message addressed to the page.
    async grant(tab: Tabs.Tab, sender: Runtime.MessageSender) {
        const { documentId, documentLifecycle } = sender as Runtime.MessageSender & {
            documentId?: string;
            documentLifecycle?: string;
        };
        const { id, url, windowId } = tab;
        if (!documentId || documentLifecycle !== "active" || id === undefined || !url || windowId === undefined)
            return false;
        const unlock = await this.restore();
        if (!unlock || !this.app.settings.extensionInlinePicker || !this.app.settings.extensionInline) return false;
        const grant: Grant = {
            token: crypto.randomUUID(),
            documentId,
            url,
            windowId,
            unlockId: unlock.unlockId,
            until: Date.now() + 5000,
        };
        this.grants.set(id, grant);
        setTimeout(() => {
            if (this.grants.get(id) === grant) this.grants.delete(id);
        }, 5000);
        return grant.token;
    }

    connect(port: Runtime.Port) {
        if (port.name === sidebarPort) return this.connectSidebar(port);
        const frame = port.name === framePort;
        if (!frame && port.name !== pickerPort) return;
        const sender = port.sender as
            | (Runtime.MessageSender & { origin?: string; documentLifecycle?: string })
            | undefined;
        const path = browser.runtime.getURL(framePath);
        if (
            sender?.id !== browser.runtime.id ||
            (frame
                ? process.env.PL_EXTENSION_BROWSER !== "chromium" ||
                  !sender.tab ||
                  !sender.frameId ||
                  sender.frameId < 1 ||
                  sender.url !== path ||
                  sender.origin !== browser.runtime.getURL("").replace(/\/$/, "") ||
                  sender.documentLifecycle !== "active"
                : sender.tab || sender.url?.split("#")[0] !== browser.runtime.getURL("popup.html"))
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
            void this.run(async () => {
                const tabId = frame ? sender.tab?.id : data?.tabId;
                const grant = frame ? this.grants.get(tabId) : undefined;
                if (frame) {
                    if (
                        !grant ||
                        grant.token !== data?.token ||
                        grant.until <= Date.now() ||
                        grant.url !== sender.tab?.url ||
                        grant.windowId !== sender.tab?.windowId ||
                        !this.app.settings.extensionInline ||
                        !this.app.settings.extensionInlinePicker
                    )
                        return;
                    this.grants.delete(tabId);
                }
                const unlock = await this.restore();
                if (!unlock || unlock.unlockId !== (frame ? grant?.unlockId : data?.unlockId) || closed) return;
                const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
                if (!tab || tab.id !== tabId || tab.url !== (frame ? grant?.url : data?.url)) return;
                if (grant && (tab.windowId !== grant.windowId || !(await browser.windows.get(grant.windowId)).focused))
                    return;
                session = await this.transport.prepare(tab, undefined, grant);
                if (!session || closed) {
                    session?.close();
                    return;
                }
                const target = session;
                const unlockId = unlock.unlockId;
                const { choices, refs, hasPasskey } = this.candidates(target, frame, !frame && target.allowText);
                if (!refs.size && !frame) {
                    target.close();
                    if (!this.app.settings.extensionInline) return;
                    port.postMessage({ origin: target.origin, action: target.action, inline: true, choices: [] });
                    return true;
                }
                let choosing = false;
                if (frame)
                    target.onClose = () => {
                        if (!closed && !choosing) port.disconnect();
                    };
                const choose = (id: unknown) => {
                    port.onMessage.removeListener(choose);
                    choosing = true;
                    const selected = typeof id === "string" ? refs.get(id) : undefined;
                    void this.run(async () =>
                        selected &&
                        !closed &&
                        target.active &&
                        (!frame || (this.app.settings.extensionInline && this.app.settings.extensionInlinePicker))
                            ? this.fill(target, unlockId, selected, frame ? undefined : port)
                            : "changed"
                    )
                        .catch(() => "changed")
                        .then((result) => {
                            if (!closed) port.postMessage({ result });
                        })
                        .finally(close);
                };
                port.onMessage.addListener(choose);
                const suggestions: Suggestions = {
                    origin: target.origin,
                    inline: this.app.settings.extensionInline,
                    action: target.action,
                    choices,
                    ...(!frame && { bindings: this.bindings(refs), focused: target.focused }),
                    hasPasskey,
                    locale: this.app.state.device.locale,
                    expires: Math.min(Date.now() + lifetime, unlock.expiresAt ?? Infinity),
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
            void this.run(async () => {
                const { tabId, windowId, url, unlockId, field } = data;
                const origin = loginOrigin(url);
                if (
                    !origin ||
                    !Number.isInteger(tabId) ||
                    !Number.isInteger(windowId) ||
                    !isFieldFocus(field) ||
                    !unlockId ||
                    (await this.restore())?.unlockId !== unlockId
                )
                    return false;
                const active = async () => {
                    const tab = await browser.tabs.get(tabId);
                    return !closed && tab.active && tab.windowId === windowId && tab.url === url ? tab : undefined;
                };
                if (!(await active())) return false;
                const { choices, refs } = this.candidates(
                    { origin, action: field.action, request: undefined },
                    true,
                    field.allowText === true
                );
                const choose = (id: unknown) => {
                    port.onMessage.removeListener(choose);
                    void this.run(async (): Promise<Outcome> => {
                        const ref = typeof id === "string" && refs.get(id);
                        if (!ref || ref.action === "passkey" || closed || (await this.restore())?.unlockId !== unlockId)
                            return "changed";
                        const tab = await active();
                        if (!tab || !(await browser.windows.get(windowId)).focused || closed) return "changed";
                        session = await this.transport.prepare(tab, undefined, undefined, field.token);
                        if (closed || !session || session.origin !== origin || session.action !== field.action)
                            return "changed";
                        return this.fill(session, unlockId, ref);
                    })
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
                    choices,
                    bindings: this.bindings(refs),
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

    private bindings(refs: Map<string, Candidate>): ItemBinding[] {
        return Array.from(refs.values(), (ref) => ({
            id: ref.id,
            itemId: ref.itemId,
            vaultId: ref.vaultId,
            updated: ref.updated,
            action: ref.action,
            ...(ref.action === "passkey" ? { passkeyName: ref.name } : { index: ref.index }),
        }));
    }

    private candidates(target: Pick<FillSession, "origin" | "action" | "request">, frame: boolean, allowText: boolean) {
        const rows: Candidate[] = [];
        const refs = new Map<string, Candidate>();
        for (const vault of passkeyVaults(this.app)) {
            for (const item of vault.items) {
                const options = loginOptions(item, target.origin, target.action, allowText);
                const pair = options[0]?.action === "login";
                let primary: Candidate | undefined;
                for (const option of options) {
                    const { username, action, index, label } = option;
                    const ref: Candidate = {
                        id: crypto.randomUUID(),
                        action,
                        index,
                        manualText: option.manualText,
                        itemId: item.id,
                        vaultId: vault.id,
                        updated: item.updated.getTime(),
                        revision: vault.revision,
                        name: option.manualText ? item.name : username?.value || item.name,
                        description: [username && item.name, !pair && options.length > 1 && label, vault.label]
                            .filter(Boolean)
                            .join(" · "),
                        used: this.app.account?.itemLastUsed.get(item.id)?.getTime() || 0,
                    };
                    refs.set(ref.id, ref);
                    // Manual text choices only get a private field binding, never a
                    // suggestion, identifier, or button in the embedded picker.
                    if (option.manualText) continue;
                    if (primary && action !== "login" && label) {
                        const text =
                            action === "username" && ref.name !== primary.name ? [label, ref.name].join(" · ") : label;
                        (primary.fields ??= []).push({ id: ref.id, action, label: text });
                    } else {
                        rows.push(ref);
                        if (pair) primary = ref;
                    }
                }
            }
        }
        const keys = target.request ? this.passkeys.conditionalChoices(target.origin, target.request) : [];
        if (!frame)
            for (const choice of keys) {
                const ref: Candidate = { ...choice, action: "passkey", id: crypto.randomUUID() };
                refs.set(ref.id, ref);
                rows.push(ref);
            }
        rows.sort(
            (a, b) =>
                Number(b.action === "passkey") - Number(a.action === "passkey") ||
                b.used - a.used ||
                a.name.localeCompare(b.name)
        );
        const choices = rows.map(({ id, name, description, action, fields }) => ({
            id,
            name,
            description,
            action,
            fields,
        }));
        return { choices, refs, hasPasskey: keys.length > 0 };
    }

    private async fill(target: FillSession, unlockId: string, ref: Candidate, picker?: Runtime.Port): Promise<Outcome> {
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (ref.action === "passkey") {
            if (!picker || !target.request) return "changed";
            const result = await this.passkeys.approveConditional(
                target.origin,
                target.request,
                ref.key,
                unlockId,
                () => target.active
            );
            if (!result) return "changed";
            const outcome = await target.deliver(
                { assertion: result.assertion },
                unlock.expiresAt,
                () => isValidUnlockState(unlock, this.app.account?.id),
                picker
            );
            if (outcome === "filled") {
                await this.app.updateLastUsed(result.item, result.credentialId).catch(() => {});
                // An account sync must not keep successful sign-in UI waiting.
                void this.run(async () => {
                    if ((await this.restore())?.unlockId === unlockId) await this.app.syncAccount();
                }).catch(() => {});
            }
            return outcome;
        }
        if (!target.active || !(await refreshLoginVault(this.app, ref.vaultId))) return "changed";
        const lookup = () =>
            passkeyVaults(this.app)
                .find((v) => v.id === ref.vaultId && v.revision === ref.revision)
                ?.items.get(ref.itemId);
        const item = lookup();
        if (!item || item.updated.getTime() !== ref.updated) return "changed";
        if (ref.manualText && (!target.allowText || target.focused !== "username")) return "changed";
        const fields = loginOptions(item, target.origin, target.action, ref.manualText).find(
            (f) => f.index === ref.index && f.action === ref.action
        );
        if (
            !fields ||
            fields.action !== ref.action ||
            fields.manualText !== ref.manualText ||
            (fields.manualText ? item.name : fields.username?.value || item.name) !== ref.name
        )
            return "changed";
        const values: Values = {};
        if (ref.action === "totp" && fields.totp) values.totp = await fields.totp.transform();
        if ((ref.action === "login" || ref.action === "username") && fields.username)
            values.username = fields.username.value;
        if ((ref.action === "login" || ref.action === "password") && fields.password)
            values.password = fields.password.value;
        const outcome = await target.deliver(
            {
                values,
                manualText: ref.manualText,
                only:
                    target.action === "login" && (ref.action === "password" || ref.action === "username")
                        ? ref.action
                        : undefined,
            },
            unlock.expiresAt,
            () => lookup() === item && isValidUnlockState(unlock, this.app.account?.id),
            picker
        );
        if (outcome === "filled") await this.app.updateLastUsed(item).catch(() => {});
        return outcome;
    }
}
