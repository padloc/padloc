import { preferences } from "../preferences";
import { itemIcon } from "@padloc/app/src/lib/item-icon";
import { refreshCredentialVault } from "../vault-access";
import { fillWarning } from "./feedback";
import type { VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import { FieldType } from "@padloc/core/src/item";
import type { PasskeyProvider } from "../passkeys/provider";
import type { ShortcutAction } from "./shortcut";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import type { App } from "@padloc/core/src/app";
import { loginOrigin } from "@padloc/core/src/autofill";
import { loginOptions, Option, pickerOrigin } from "./options";
import { passkeyVaults } from "@padloc/core/src/passkeys/items";
import { isValidUnlockState, UnlockState } from "../unlock-state";
import { FillSession, FillTransport } from "./transport";
import {
    framePort,
    framePath,
    InlineData,
    InlineRow,
    lifetime,
    Outcome,
    pickerPort,
    sidebarPort,
    sidebarPath,
    FieldFocus,
    LoginFrame,
    isFieldFocus,
    isPreviewRole,
    ItemBinding,
    Suggestions,
    Values,
} from "./protocol";

import { permissionKey, sameFrame } from "./frames";
import { children } from "./frame-navigation";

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

type ChoiceResult = Outcome | (() => Promise<Outcome>);
function finishChoice(result: ChoiceResult) {
    return typeof result === "function" ? result() : result;
}

type Candidate = {
    id: string;
    itemId: string;
    vaultId: string;
    updated: number;
    name: string;
    used: number;
} & (
    | { action: "passkey"; key: string }
    | { action: Option["action"]; index?: number; manualText?: boolean; revision: string }
);

// Shared access may have changed since the site menu was built. A cached
// shared vault alone cannot authorize release when the server is unreachable.
export async function refreshLoginVault(app: App, id: string) {
    const vault = passkeyVaults(app).find((v) => v.id === id);
    if (!vault) return false;
    return !vault.org || refreshCredentialVault(app, vault);
}

export class LoginPicker {
    constructor(
        private app: App,
        private transport: FillTransport,
        private passkeys: PasskeyProvider,
        private run: <T>(fn: () => Promise<T>) => Promise<T>,
        private restore: () => Promise<UnlockState | null>,
        private prefersPopup: () => boolean
    ) {}

    private grants = new Map<
        number,
        {
            frame?: LoginFrame;
            token: string;
            documentId: string;
            url: string;
            windowId: number;
            unlockId?: string;
            until: number;
        }
    >();

    // A detail link outlives the frame while Chrome opens the extension.
    // Never send item IDs or fill actions via the page.
    private details = new Map<
        number,
        {
            url: string;
            windowId: number;
            unlockId: string;
            expires: number;
            items: Map<string, { itemId: string; vaultId: string }>;
        }
    >();

    async resolveInlineItem(tabId: number, token: string, unlockId: string) {
        const link = this.details.get(tabId);
        const item = link?.items.get(token);
        if (!link || !item || link.unlockId !== unlockId) return null;
        const tab = await browser.tabs.get(tabId);
        const unlock = await this.restore();
        if (this.details.get(tabId) !== link) return null;
        this.details.delete(tabId);
        if (
            !tab.active ||
            tab.url !== link.url ||
            tab.windowId !== link.windowId ||
            unlock?.unlockId !== unlockId ||
            Date.now() >= link.expires ||
            this.app.getItem(item.itemId)?.vault.id !== item.vaultId
        )
            return null;
        return item.itemId;
    }

    private async approvalKey(origin: string, frame: LoginFrame, ref: Candidate) {
        if (!this.app.account) throw new Error("Locked");
        return permissionKey(this.app.account.id, ref, origin, frame.origin);
    }

    private async approvals(origin: string, frame: LoginFrame, refs: Map<string, Candidate>) {
        const keys = await Promise.all(
            Array.from(refs.values(), async (ref) => [ref.id, await this.approvalKey(origin, frame, ref)] as const)
        );
        const stored = await browser.storage.local.get(keys.map(([, key]) => key));
        return new Set(keys.filter(([, key]) => stored[key] === true).map(([id]) => id));
    }

    async grant(tab: Tabs.Tab, documentId: string, frame?: LoginFrame) {
        const { id, url, windowId } = tab;
        if (id === undefined || !url || windowId === undefined) return false;
        const unlock = await this.restore();
        const origin = pickerOrigin(url);
        if (!origin || !this.app.account) return false;
        if (frame && frame.origin !== origin) {
            // Before approval an icon click opens the trusted extension UI.
            if (!unlock) return false;
            const refs = this.candidates({ origin, action: "login", request: undefined }, false);
            for (const [id, ref] of this.candidates({ origin, action: "totp", request: undefined }, false))
                refs.set(id, ref);
            if (!(await this.approvals(origin, frame, refs)).size) return false;
        }
        // Mount the same frame whether locked, empty or matched. Only the
        // authenticated extension frame should learn which view to display.
        const grant = {
            token: crypto.randomUUID(),
            frame,
            documentId,
            url,
            windowId,
            unlockId: unlock?.unlockId,
            until: Date.now() + 5000,
        };
        this.details.delete(id);
        this.grants.set(id, grant);
        setTimeout(() => {
            if (this.grants.get(id) === grant) this.grants.delete(id);
        }, 5000);
        return grant.token;
    }

    cancel(windowId?: number) {
        for (const [tab, link] of this.details)
            if (windowId === undefined || link.windowId === windowId) this.details.delete(tab);
        for (const [tab, grant] of this.grants)
            if (windowId === undefined || grant.windowId === windowId) this.grants.delete(tab);
        this.transport.cancel(windowId);
    }

    connect(port: Runtime.Port) {
        if (process.env.PL_EXTENSION_INLINE_PICKER === "1" && port.name === framePort) return this.connectFrame(port);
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
            void this.run(async () => {
                const unlock = await this.restore();
                if (!unlock || unlock.unlockId !== data?.unlockId || closed) return;
                const [tab] = await browser.tabs.query({ currentWindow: true, active: true });
                if (!tab || tab.id !== data.tabId || tab.url !== data.url) return;
                session = await this.transport.discover(tab);
                if (!session || closed) {
                    session?.close();
                    return;
                }
                const target = session;
                const unlockId = unlock.unlockId;
                const refs = this.candidates(target, target.allowText, preferences.current.extensionAutofillFromApp);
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
                        if (!isPreviewRole(role) || !roles.has(role) || !preferences.current.extensionAutofillFromApp)
                            return;
                        void this.run(async () => {
                            if (closed || version !== generation || !target.active) return;
                            const state = await this.restore();
                            if (state?.unlockId !== unlockId) return;
                            const active = await browser.tabs.get(target.tabId);
                            if (
                                !closed &&
                                version === generation &&
                                preferences.current.extensionAutofillFromApp &&
                                isValidUnlockState(state, this.app.account?.id) &&
                                active.active &&
                                active.windowId === tab.windowId &&
                                active.url === tab.url
                            )
                                target.preview(role);
                        }).catch(() => {});
                        return;
                    }
                    port.onMessage.removeListener(choose);
                    const { ref: selected, approval } = selection(id, refs);
                    void this.run(
                        async (): Promise<ChoiceResult> =>
                            selected && !closed && target.active
                                ? this.choose(target, unlockId, selected, port, approval)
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
                    bindings: await this.bindings(refs, target.origin, target.frame),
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

    // Send only display labels, icons and opaque actions to the authenticated
    // frame. Passkey account labels distinguish credentials. Password field values stay in the worker.
    private async inlineRows(target: FillSession) {
        const request = target.focused === "username" ? target.request : undefined;
        const refs = this.candidates({ origin: target.origin, action: target.action, request }, false);
        if (target.frame && target.frame.origin !== target.origin) {
            const approved = await this.approvals(target.origin, target.frame, refs);
            for (const id of refs.keys()) if (!approved.has(id)) refs.delete(id);
        }
        const groups = new Map<string, Candidate[]>();
        const passkeyRows = new Map<string, InlineRow[]>();
        const rows: InlineRow[] = [];
        const allowed = new Map<string, Candidate>();
        // A focus event must never trigger a lookup for another saved site.
        const host = new URL(target.origin).hostname;
        const favicons = this.app.settings.favicons;
        const details = new Map<string, { itemId: string; vaultId: string }>();
        const header = (item: VaultItem, vaultId: string) => {
            const itemToken = crypto.randomUUID();
            details.set(itemToken, { itemId: item.id, vaultId });
            return { itemToken, name: item.name, ...itemIcon(item, favicons, host) };
        };
        for (const ref of Array.from(refs.values()).sort((a, b) => b.used - a.used)) {
            const key = JSON.stringify([ref.vaultId, ref.itemId]);
            if (ref.action === "passkey") {
                const item = this.app.getVault(ref.vaultId)?.items.get(ref.itemId);
                if (!item) continue;
                allowed.set(ref.id, ref);
                const row: InlineRow = {
                    ...header(item, ref.vaultId),
                    passkey: ref.id,
                    account: ref.name,
                    passkeyLabel: $l("Use Passkey"),
                };
                rows.push(row);
                if (!passkeyRows.has(key)) passkeyRows.set(key, []);
                passkeyRows.get(key)!.push(row);
                continue;
            }
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(ref);
        }
        for (const [key, group] of groups) {
            const first = group[0];
            const item = this.app.getVault(first.vaultId)?.items.get(first.itemId);
            if (!item) continue;
            const fields = group.filter((ref) => ref.action === target.focused);
            const usernames = fields.filter(
                (ref) =>
                    ref.action === "username" &&
                    ref.index !== undefined &&
                    item.fields[ref.index].type === FieldType.Username
            );
            const choices = usernames.length ? usernames : fields;
            // Keep ambiguous fields in the extension's full matching list.
            if (choices.length !== 1) continue;
            const field = choices[0];
            if (field.action === "passkey" || field.index === undefined) continue;
            const source = item.fields[field.index];
            const login = group.find((ref) => ref.action === "login");
            const keys = login && passkeyRows.get(key);
            if (keys) for (const row of keys) row.methodLabel = $l("Passkey");
            allowed.set(field.id, field);
            if (login) allowed.set(login.id, login);
            rows.push({
                ...header(item, first.vaultId),
                methodLabel: keys ? $l("Password") : undefined,
                field: field.id,
                fieldLabel: $l("Fill {0}", source.name.trim() || source.def.name),
                fieldIcon: source.icon,
                login: login?.id,
            });
        }
        return { rows, allowed, details };
    }

    private connectFrame(port: Runtime.Port) {
        const sender = port.sender as
            | (Runtime.MessageSender & { origin?: string; documentLifecycle?: string })
            | undefined;
        const id = sender?.tab?.id;
        if (
            id === undefined ||
            sender?.id !== browser.runtime.id ||
            !sender.frameId ||
            sender.frameId < 1 ||
            sender.url !== browser.runtime.getURL(framePath) ||
            sender.origin !== browser.runtime.getURL("").slice(0, -1) ||
            sender.documentLifecycle !== "active"
        )
            return port.disconnect();
        let closed = false;
        let session: FillSession | undefined;
        const close = () => {
            if (closed) return;
            closed = true;
            session?.releasePicker();
            port.disconnect();
        };
        port.onDisconnect.addListener(close);
        const start = (data: unknown) => {
            port.onMessage.removeListener(start);
            void this.run(async () => {
                const grant = this.grants.get(id);
                if (
                    !grant ||
                    !data ||
                    typeof data !== "object" ||
                    !("token" in data) ||
                    grant.token !== data.token ||
                    grant.until <= Date.now() ||
                    sender.tab?.url !== grant.url ||
                    sender.tab.windowId !== grant.windowId
                )
                    return;
                this.grants.delete(id);
                if (grant.frame) {
                    const info = (await browser.webNavigation.getFrame({ tabId: id, frameId: sender.frameId! })) as {
                        parentDocumentId?: string;
                        documentId?: string;
                    } | null;
                    if (
                        info?.parentDocumentId !== grant.documentId ||
                        !info.documentId ||
                        info.documentId !== (sender as { documentId?: string }).documentId
                    )
                        return;
                }
                const active = async () => {
                    const tab = await browser.tabs.get(id);
                    if (
                        closed ||
                        !tab.active ||
                        tab.url !== grant.url ||
                        tab.windowId !== grant.windowId ||
                        preferences.current.extensionInline === "never" ||
                        !(await browser.windows.get(grant.windowId)).focused
                    )
                        return;
                    return tab;
                };
                const unlock = await this.restore();
                if (unlock?.unlockId !== grant.unlockId) return;
                const tab = await active();
                if (!tab || closed) return;
                const target = await this.transport.prepare(tab, { inline: grant, frame: grant.frame });
                session = target;
                if (!target || !target.focused || !target.active || closed) {
                    target?.close();
                    return;
                }
                target.onClose = close;
                const common = {
                    origin: target.frame?.origin ?? target.origin,
                    closeLabel: $l("Close"),
                    expires: Math.min(Date.now() + lifetime, unlock?.expiresAt ?? Infinity),
                };
                const items = unlock && (await this.inlineRows(target));
                if (!unlock || !items?.rows.length) {
                    // Navigation only. Neither view can submit a fill action.
                    port.onMessage.addListener(close);
                    const view: InlineData = unlock
                        ? {
                              ...common,
                              openLabel: this.prefersPopup() ? $l("Open in popup") : $l("Open in sidebar"),
                              ...(this.prefersPopup() ? { popup: true } : {}),
                              emptyLabel: $l("No matching items found"),
                              createLabel: $l("Create Item"),
                              browseLabel: $l("Browse Items"),
                          }
                        : { ...common, locked: true, openLabel: $l("Unlock") };
                    port.postMessage(view);
                    return true;
                }
                const { rows, allowed, details } = items;
                const link = {
                    url: grant.url,
                    windowId: grant.windowId,
                    unlockId: unlock.unlockId,
                    expires: common.expires,
                    items: details,
                };
                this.details.set(id, link);
                setTimeout(() => {
                    if (this.details.get(id) === link) this.details.delete(id);
                }, lifetime);
                const choose = (key: unknown) => {
                    port.onMessage.removeListener(choose);
                    const ref = typeof key === "string" && allowed.get(key);
                    if (!ref) return close();
                    // Delivery closes the document session before its result
                    // resolves. Keep only the frame port for the final status.
                    target.onClose = undefined;
                    void this.run(async (): Promise<ChoiceResult> => {
                        if ((await active()) && !closed && target.active)
                            return this.choose(target, unlock.unlockId, ref, "inline");
                        return "changed";
                    })
                        .then(finishChoice)
                        .catch(() => "changed" as const)
                        .then((result) => {
                            if (!closed && result !== "filled" && ref.action !== "passkey")
                                port.postMessage({ warning: fillWarning(result) });
                        })
                        .finally(close)
                        .catch(() => {});
                };
                port.onMessage.addListener(choose);
                port.postMessage({
                    ...common,
                    rows,
                    itemsLabel: $l("Items"),
                    openLabel: $l("View Item"),
                    openPadlocLabel: $l("Open In Padloc"),
                    loginLabel: $l("Fill Login"),
                } satisfies InlineData);
                return true;
            }).then((shown) => {
                if (!shown) close();
            }, close);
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
                const origin = pickerOrigin(url);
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
                const initial = await active();
                if (!initial || (field.frame && !(await children(initial)).some((f) => sameFrame(f, field.frame!))))
                    return false;
                const refs = this.candidates(
                    { origin, action: field.action, request: field.frame ? undefined : field.request },
                    !field.frame && field.allowText === true,
                    preferences.current.extensionAutofillFromApp
                );
                const choose = (id: unknown) => {
                    port.onMessage.removeListener(choose);
                    void this.run(async (): Promise<ChoiceResult> => {
                        const { ref, approval } = selection(id, refs);
                        if (!ref || closed || (await this.restore())?.unlockId !== unlockId) return "changed";
                        const tab = await active();
                        if (!tab || !(await browser.windows.get(windowId)).focused || closed) return "changed";
                        session = await this.transport.prepare(tab, { sidebarToken: field.token, frame: field.frame });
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
                        return this.choose(session, unlockId, ref, port, approval);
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
                    bindings: await this.bindings(refs, origin, field.frame),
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

    // Count items before filtering by form step. An email-only page must not
    // silently select one account just because another uses a username.
    async shortcutsEnabled(origin: string) {
        if (this.app.state.locked) return (await this.app.state.index.matchHost(new URL(origin).host)) <= 1;
        let found = false;
        for (const vault of passkeyVaults(this.app)) {
            for (const item of vault.items) {
                if (!loginOptions(item, origin, "login").length) continue;
                if (found) return false;
                found = true;
            }
        }
        return true;
    }

    // A keyboard gesture selects a role, never an item ID supplied by the page.
    async shortcut(tab: Tabs.Tab, token: string, action: ShortcutAction) {
        const unlock = await this.restore();
        const origin = tab.url && loginOrigin(tab.url);
        if (!origin || !(await this.shortcutsEnabled(origin))) return "changed";
        if (!unlock) return "choose";
        const target = await this.transport.prepare(tab, { shortcutToken: token });
        if (!target) return "changed";
        try {
            if (
                (target.focused !== "username" && target.focused !== "password") ||
                (action === "login" ? target.action !== "login" : action !== target.focused)
            )
                return "changed";
            const refs = this.candidates({ origin: target.origin, action: target.action, request: undefined }, false);
            const candidates = Array.from(refs.values());
            const first = candidates[0];
            if (!first) return "choose";
            if (candidates.some((ref) => ref.itemId !== first.itemId || ref.vaultId !== first.vaultId))
                return "changed";
            const matches = candidates.filter((ref) => ref.action === action);
            // A typed username takes precedence over an extra contact email,
            // just as it does when the full login is selected.
            const item = this.app.getVault(first.vaultId)?.items.get(first.itemId);
            const usernames =
                action === "username"
                    ? matches.filter(
                          (ref) =>
                              ref.action === "username" &&
                              ref.index !== undefined &&
                              item?.fields[ref.index]?.type === FieldType.Username
                      )
                    : [];
            const choices = usernames.length ? usernames : matches;
            if (choices.length !== 1) return "choose";
            return await this.fill(target, unlock.unlockId, choices[0]);
        } finally {
            target.close();
        }
    }

    private async bindings(refs: Map<string, Candidate>, origin: string, frame?: LoginFrame): Promise<ItemBinding[]> {
        const approved = frame && frame.origin !== origin ? await this.approvals(origin, frame, refs) : undefined;
        return Array.from(refs.values(), (ref) => ({
            id: ref.id,
            ...(approved && !approved.has(ref.id) ? { confirmOrigin: frame!.origin } : {}),
            itemId: ref.itemId,
            vaultId: ref.vaultId,
            updated: ref.updated,
            action: ref.action,
            ...(ref.action === "passkey" ? { passkeyName: ref.name } : { index: ref.index }),
        }));
    }

    private candidates(
        target: Pick<FillSession, "origin" | "action" | "request">,
        allowText: boolean,
        includeFields = true
    ) {
        const refs = new Map<string, Candidate>();
        for (const vault of includeFields ? passkeyVaults(this.app) : []) {
            for (const item of vault.items) {
                for (const option of loginOptions(item, target.origin, target.action, allowText)) {
                    const id = crypto.randomUUID();
                    refs.set(id, {
                        id,
                        action: option.action,
                        index: option.index,
                        manualText: option.manualText,
                        itemId: item.id,
                        vaultId: vault.id,
                        updated: item.updated.getTime(),
                        revision: vault.revision,
                        name: option.manualText ? item.name : option.username?.value || item.name,
                        used: this.app.account?.itemLastUsed.get(item.id)?.getTime() || 0,
                    });
                }
            }
        }
        if (target.request) {
            for (const choice of this.passkeys.conditionalChoices(target.origin, target.request)) {
                const id = crypto.randomUUID();
                refs.set(id, { ...choice, action: "passkey", id });
            }
        }
        return refs;
    }

    private async choose(
        target: FillSession,
        unlockId: string,
        ref: Candidate,
        source: Runtime.Port | "inline",
        approval?: string
    ): Promise<ChoiceResult> {
        if (target.frame) {
            if (ref.action === "passkey" || ref.manualText) return "changed";
            if (target.frame.origin !== target.origin) {
                const key = await this.approvalKey(target.origin, target.frame, ref);
                if (source === "inline" || !approval) {
                    if ((await browser.storage.local.get(key))[key] !== true) return "changed";
                }
                const result = await this.fill(target, unlockId, ref, source);
                if (result === "filled" && source !== "inline" && approval === "always") {
                    await browser.storage.local.set({ [key]: true });
                }
                return result;
            }
        }
        if (ref.action !== "passkey") return this.fill(target, unlockId, ref, source);
        const picker = source && source !== "inline" && source.name === pickerPort ? source : undefined;
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (!target.request || (source === "inline" && target.focused !== "username")) return "changed";
        const signal = await target.beginVerification(picker);
        if (target.request.userVerification === "required" && !signal) return "changed";
        const request = target.request;
        // Do not block lock, logout or account changes while waiting for the user.
        const sign = async () => {
            try {
                const result = await this.passkeys.approveConditional(
                    target.origin,
                    request,
                    ref.key,
                    unlockId,
                    () => target.active,
                    ref,
                    signal ? { signal, tabId: target.tabId, port: source === "inline" ? undefined : source } : undefined
                );
                const deliver = async (): Promise<Outcome> => {
                    const unlock = await this.restore();
                    if (!unlock || unlock.unlockId !== unlockId || !target.active) return "changed";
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
                };
                return await (signal ? this.run(deliver) : deliver());
            } finally {
                target.close();
            }
        };
        return signal ? sign : sign();
    }

    private async fill(
        target: FillSession,
        unlockId: string,
        ref: Candidate,
        source?: Runtime.Port | "inline"
    ): Promise<Outcome> {
        const picker = source && source !== "inline" && source.name === pickerPort ? source : undefined;
        // Inline actions and keyboard shortcuts are independent of the app preference.
        const allowed = () => !source || source === "inline" || preferences.current.extensionAutofillFromApp;
        if (!allowed()) return "changed";
        const unlock = await this.restore();
        if (!unlock || unlock.unlockId !== unlockId) return "changed";
        if (ref.action === "passkey") return "changed";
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
            () => allowed() && lookup() === item && isValidUnlockState(unlock, this.app.account?.id),
            picker
        );
        if (outcome === "filled") await this.app.updateLastUsed(item).catch(() => {});
        return outcome;
    }
}
