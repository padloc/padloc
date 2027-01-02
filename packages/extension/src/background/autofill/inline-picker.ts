import { preferences } from "../../lib/preferences";
import { itemIcon } from "@padloc/app/src/lib/item-icon";
import { fillWarning } from "../../lib/autofill/feedback";
import type { VaultItem } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";
import browser, { Runtime, Tabs } from "webextension-polyfill";
import { preferredLoginOptions } from "@padloc/core/src/credential-selection";
import { pickerOrigin } from "../../lib/autofill/options";
import { FillSession } from "./transport";
import { framePath, InlineData, InlineRow, lifetime, LoginFrame } from "../../lib/autofill/protocol";
import { LoginActions, finishChoice, type ChoiceResult, type Candidate } from "./login-actions";

// Only the embedded picker uses launch grants and opaque item links.
export class InlinePicker {
    constructor(private actions: LoginActions) {}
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
        const unlock = await this.actions.restore();
        if (this.details.get(tabId) !== link) return null;
        this.details.delete(tabId);
        if (
            !tab.active ||
            tab.url !== link.url ||
            tab.windowId !== link.windowId ||
            unlock?.unlockId !== unlockId ||
            Date.now() >= link.expires ||
            this.actions.app.getItem(item.itemId)?.vault.id !== item.vaultId
        )
            return null;
        return item.itemId;
    }

    async grant(tab: Tabs.Tab, documentId: string, frame?: LoginFrame) {
        const { id, url, windowId } = tab;
        if (id === undefined || !url || windowId === undefined) return false;
        const unlock = await this.actions.restore();
        const origin = pickerOrigin(url);
        if (!origin || !this.actions.app.account) return false;
        if (frame && frame.origin !== origin) {
            // Before approval an icon click opens the trusted extension UI.
            if (!unlock) return false;
            const refs = this.actions.candidates({ origin, action: "login", request: undefined }, false);
            for (const [id, ref] of this.actions.candidates({ origin, action: "totp", request: undefined }, false))
                refs.set(id, ref);
            if (!(await this.actions.approvals(origin, frame, refs)).size) return false;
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
    }

    // Send only display labels, icons and opaque actions to the authenticated
    // frame. Passkey account labels distinguish credentials. Password field values stay in the worker.
    private async inlineRows(target: FillSession) {
        const request = target.focused === "username" ? target.request : undefined;
        const refs = this.actions.candidates({ origin: target.origin, action: target.action, request }, false);
        if (target.frame && target.frame.origin !== target.origin) {
            const approved = await this.actions.approvals(target.origin, target.frame, refs);
            for (const id of refs.keys()) if (!approved.has(id)) refs.delete(id);
        }
        const groups = new Map<string, Candidate[]>();
        const passkeyRows = new Map<string, InlineRow[]>();
        const rows: InlineRow[] = [];
        const allowed = new Map<string, Candidate>();
        // A focus event must never trigger a lookup for another saved site.
        const host = new URL(target.origin).hostname;
        const favicons = this.actions.app.settings.favicons;
        const details = new Map<string, { itemId: string; vaultId: string }>();
        const header = (item: VaultItem, vaultId: string) => {
            const itemToken = crypto.randomUUID();
            details.set(itemToken, { itemId: item.id, vaultId });
            return { itemToken, name: item.name, ...itemIcon(item, favicons, host) };
        };
        for (const ref of Array.from(refs.values()).sort((a, b) => b.used - a.used)) {
            const key = JSON.stringify([ref.vaultId, ref.itemId]);
            if (ref.action === "passkey") {
                const item = this.actions.app.getVault(ref.vaultId)?.items.get(ref.itemId);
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
            const item = this.actions.app.getVault(first.vaultId)?.items.get(first.itemId);
            if (!item) continue;
            const choices = preferredLoginOptions(item, group, target.focused);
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

    connect(port: Runtime.Port) {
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
            void this.actions
                .run(async () => {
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
                        const info = (await browser.webNavigation.getFrame({
                            tabId: id,
                            frameId: sender.frameId!,
                        })) as {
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
                    const unlock = await this.actions.restore();
                    if (unlock?.unlockId !== grant.unlockId) return;
                    const tab = await active();
                    if (!tab || closed) return;
                    const target = await this.actions.transport.prepare(tab, { inline: grant, frame: grant.frame });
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
                                  openLabel:
                                      preferences.current.openPadlocIn === "popup"
                                          ? $l("Open in popup")
                                          : $l("Open in sidebar"),
                                  ...(preferences.current.openPadlocIn === "popup" ? { popup: true } : {}),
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
                        void this.actions
                            .run(async (): Promise<ChoiceResult> => {
                                if ((await active()) && !closed && target.active)
                                    return this.actions.choose(target, unlock.unlockId, ref, "inline");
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
                })
                .then((shown) => {
                    if (!shown) close();
                }, close);
        };
        port.onMessage.addListener(start);
    }
}
