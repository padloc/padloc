import { passkeyVaults, savePasskey, matchingPasskeys, registrationItems } from "@padloc/core/src/passkeys/items";
import { Passkey } from "@padloc/core/src/passkey";
import type { App } from "@padloc/core/src/app";
import type { VaultItem } from "@padloc/core/src/item";
import type browser from "webextension-polyfill";
import type { Runtime } from "webextension-polyfill";
import { createPasskey, usePasskey } from "./credential";
import {
    ApprovalDetails,
    SavedItem,
    approvalPortPrefix,
    approvalPopupPath,
    CeremonyResult,
    ceremonyPort,
    ceremonyTimeout,
    isPasskeyRequest,
    PasskeyRequest,
    passkeyDemoOrigin,
    relyingParty,
    passkeyOrigin,
} from "./protocol";

interface Ceremony {
    token: string;
    tabId: number;
    site: Runtime.Port;
    origin: string;
    favicon?: string;
    rpId: string;
    request: PasskeyRequest;
    timer: ReturnType<typeof setTimeout>;
    popupTimer?: ReturnType<typeof setTimeout>;
    accountId?: string;
    unlockId?: string;
    prompt?: Runtime.Port;
    approving?: boolean;
}

export class PasskeyProvider {
    private _pending = new Map<string, Ceremony>();
    private _openingTabs = new Set<number>();

    constructor(
        private _browser: typeof browser,
        private _app: App,
        private _run: <T>(fn: () => Promise<T>) => Promise<T>,
        private _getUnlockId: () => Promise<string | undefined>
    ) {}

    connect(port: Runtime.Port) {
        if (port.sender?.id !== this._browser.runtime.id) return;
        if (port.name === ceremonyPort && port.sender.frameId === 0) {
            const start = (request: unknown) => {
                port.onMessage.removeListener(start);
                this._start(port, request);
            };
            port.onMessage.addListener(start);
        } else if (port.name.startsWith(approvalPortPrefix)) {
            this._connectApproval(port);
        }
    }

    cancelAll(includeLockedRequests = true) {
        for (const ceremony of this._pending.values()) {
            if (includeLockedRequests || ceremony.unlockId) this._finish(ceremony, { status: "cancel" });
        }
    }

    private _start(site: Runtime.Port, request: unknown) {
        const tabId = site.sender?.tab?.id;
        const origin = passkeyOrigin(site.sender, process.env.PL_EXTENSION_BROWSER);
        if (
            tabId === undefined ||
            !origin ||
            !isPasskeyRequest(request) ||
            this._pending.size >= 4 ||
            this._openingTabs.has(tabId) ||
            Array.from(this._pending.values()).some((ceremony) => ceremony.tabId === tabId)
        ) {
            site.postMessage({ status: "native" });
            return;
        }
        const rpId = relyingParty(origin, request.rpId);
        if (!rpId) {
            site.postMessage({ status: "native" });
            return;
        }

        const token = crypto.randomUUID();
        const ceremony: Ceremony = {
            token,
            site,
            tabId,
            origin,
            rpId,
            request,
            timer: setTimeout(() => this._finish(ceremony, { status: "cancel" }), ceremonyTimeout),
        };
        this._pending.set(token, ceremony);
        site.onDisconnect.addListener(() => this._finish(ceremony));
        void this._prepare(ceremony).catch(() => this._finish(ceremony, { status: "native" }));
    }

    private async _prepare(ceremony: Ceremony) {
        if (process.env.PL_EXTENSION_BROWSER === "firefox") {
            // Earlier versions require a user gesture in the extension to open the popup.
            const { version } = await this._browser.runtime.getBrowserInfo();
            if (!(parseInt(version, 10) >= 149)) {
                this._finish(ceremony, { status: "native" });
                return;
            }
        }
        const available = await this._run(async () => {
            if (!this._pending.has(ceremony.token)) return false;
            if (!this._app.state.loggedIn || !this._app.account) return false;
            if (ceremony.request.operation === "create" && !this._app.authInfo?.supportsPasskeys) return false;
            const unlockId = await this._getUnlockId();
            ceremony.accountId = this._app.account.id;
            // Offer to look up passkeys after unlock. The site receives no
            // indication that a specific credential exists in a locked vault.
            return !unlockId || this._loadMatches(ceremony, unlockId);
        });
        if (!this._pending.has(ceremony.token)) return;
        if (!available) {
            this._finish(ceremony, { status: "native" });
            return;
        }
        const tab = await this._browser.tabs.get(ceremony.tabId);
        const sourceWindow = tab.windowId === undefined ? undefined : await this._browser.windows.get(tab.windowId);
        if (
            !tab.active ||
            !sourceWindow?.focused ||
            sourceWindow.id === undefined ||
            !this._pending.has(ceremony.token)
        ) {
            this._finish(ceremony, { status: "native" });
            return;
        }

        if (ceremony.request.operation === "create" && this._app.settings.favicons) {
            ceremony.favicon = tab.favIconUrl;
        }
        const tabId = ceremony.tabId;
        this._openingTabs.add(tabId);
        try {
            await this._browser.action.setPopup({ tabId, popup: approvalPopupPath(ceremony.token) });
            const active = (await this._browser.tabs.get(tabId)).active;
            if (!this._pending.has(ceremony.token)) return;
            if (!active) {
                this._finish(ceremony, { status: "native" });
                return;
            }
            // Opening the popup can wait on its initialization. Do this outside
            // the app queue used to serve popup requests.
            await this._browser.action.openPopup({ windowId: sourceWindow.id });
            if (!ceremony.prompt && this._pending.has(ceremony.token)) {
                ceremony.popupTimer = setTimeout(() => this._finish(ceremony, { status: "native" }), 8000);
            }
        } finally {
            // Firefox must resume inheriting the toolbar preference after approval.
            await this._browser.action
                .setPopup({ tabId, popup: process.env.PL_EXTENSION_BROWSER === "firefox" ? null : "popup.html" })
                .catch(() => {});
            this._openingTabs.delete(tabId);
        }
    }

    private async _loadMatches(ceremony: Ceremony, unlockId: string) {
        if (!this._pending.has(ceremony.token) || this._app.account?.id !== ceremony.accountId) return false;
        ceremony.unlockId = unlockId;
        // Force a refresh even when the cached vault revisions look current.
        await Promise.all(this._app.vaults.map(({ id }) => this._app.syncVault({ id })));
        if (!(await this._isCurrent(ceremony))) return false;
        return ceremony.request.operation === "create"
            ? passkeyVaults(this._app, true).length > 0
            : this._matches(ceremony).length > 0;
    }

    private _matches({ rpId, request }: Pick<Ceremony, "rpId" | "request">) {
        return passkeyVaults(this._app).flatMap((vault) =>
            matchingPasskeys(vault.items, rpId, request).map((match) => ({
                ...match,
                vault,
                id: JSON.stringify([vault.id, match.item.id, match.passkey.credentialId]),
            }))
        );
    }

    private _conditionalMatches(origin: string, request: Extract<PasskeyRequest, { operation: "get" }>) {
        const rpId = relyingParty(origin, request.rpId);
        return rpId && (origin.startsWith("https://") || passkeyDemoOrigin(origin))
            ? this._matches({ rpId, request })
            : [];
    }

    conditionalChoices(origin: string, request: Extract<PasskeyRequest, { operation: "get" }>) {
        return this._conditionalMatches(origin, request).map(({ id, passkey, item, vault }) => ({
            key: id,
            itemId: item.id,
            vaultId: vault.id,
            updated: item.updated.getTime(),
            name: passkey.userName,
            description: [item.name, vault.label].join(" · "),
            used: this._app.account?.passkeyLastUsed.get(passkey.credentialId)?.getTime() || 0,
        }));
    }

    async approveConditional(
        origin: string,
        request: Extract<PasskeyRequest, { operation: "get" }>,
        key: string,
        unlockId: string,
        active: () => boolean,
        expected?: { updated: number; name: string }
    ) {
        const accountId = this._app.account?.id;
        const current = async () =>
            accountId && (await this._getUnlockId()) === unlockId && this._app.account?.id === accountId && active();
        const lookup = () =>
            this._conditionalMatches(origin, request).find(
                (match) =>
                    match.id === key &&
                    (!expected ||
                        (match.item.updated.getTime() === expected.updated && match.passkey.userName === expected.name))
            );
        const initial = lookup();
        if (!initial || !(await current())) return;
        // Apply the same refresh and unlock checks as an explicit assertion.
        const refreshed = await this._app.syncVault({ id: initial.vault.id });
        if (initial.vault.org && !refreshed) return;
        if (!(await current())) return;
        const match = lookup();
        if (!match || match.passkey.userName !== initial.passkey.userName || match.item.name !== initial.item.name)
            return;
        const { item, passkey, vault } = match;
        const assertion = await usePasskey(request, origin, passkey, {
            userVerified: request.userVerification !== "discouraged",
            backedUp: vault.items.isPasskeySynced(item.id, passkey.credentialId),
        });
        if (!(await current()) || lookup()?.passkey !== passkey) return;
        return { assertion, item, credentialId: passkey.credentialId };
    }

    private _destinations(rpId: string, userName: string) {
        return passkeyVaults(this._app, true).flatMap((vault) =>
            registrationItems(vault.items, rpId, userName).map((item) => ({
                ...item,
                vault,
                itemId: item.id,
                id: JSON.stringify([vault.id, item.id]),
                description: vault.org ? vault.label : item.description,
            }))
        );
    }

    private _connectApproval(port: Runtime.Port) {
        const token = port.name.slice(approvalPortPrefix.length);
        const ceremony = this._pending.get(token);
        if (
            !ceremony ||
            !ceremony.accountId ||
            ceremony.prompt ||
            port.sender?.tab ||
            port.sender?.url?.split("#")[0] !== this._browser.runtime.getURL(approvalPopupPath(token))
        ) {
            port.disconnect();
            return;
        }
        clearTimeout(ceremony.popupTimer);
        ceremony.prompt = port;
        port.onDisconnect.addListener(() => this._finish(ceremony, { status: "cancel" }));
        port.onMessage.addListener((data) => {
            if (typeof data !== "object" || !data) return;
            const message = data as Record<string, unknown>;
            if (message?.action === "native") this._finish(ceremony, { status: "native" });
            if (message?.action === "cancel") this._finish(ceremony, { status: "cancel" });
            const resume = message.action === "resume" && !ceremony.unlockId && typeof message.unlockId === "string";
            const approve = message.action === "approve" && !!ceremony.unlockId;
            if ((resume || approve) && !ceremony.approving && this._pending.has(token)) {
                ceremony.approving = true;
                void this._run(() =>
                    resume
                        ? this._resume(ceremony, message.unlockId as string)
                        : this._approve(ceremony, message.choice, message.itemName, message.vaultId)
                )
                    .catch(() => {
                        if (resume) this._finish(ceremony, { status: "native" });
                        else this._sendError(ceremony);
                    })
                    .finally(() => {
                        ceremony.approving = false;
                    });
            }
        });

        this._sendDetails(ceremony);
    }

    private _sendDetails(ceremony: Ceremony) {
        const { request, origin, unlockId } = ceremony;
        const details: ApprovalDetails = {
            operation: request.operation,
            origin,
            locked: !unlockId,
            choices: [],
        };
        if (unlockId) {
            if (request.operation === "create") {
                details.userName = request.userName;
                details.itemName = request.rpName?.trim() || ceremony.rpId;
                details.favicon = ceremony.favicon;
                details.vaults = passkeyVaults(this._app, true).map((vault) => ({
                    value: vault.id,
                    label: vault.label,
                    shared: !!vault.org,
                }));
                details.choices = this._destinations(ceremony.rpId, request.userName).map(
                    ({ id, name, icon, description, vault }) => ({ id, name, icon, description, shared: !!vault.org })
                );
            } else {
                details.choices = this._matches(ceremony).map(({ id, item, passkey, vault }) => ({
                    id,
                    shared: !!vault.org,
                    name: passkey.userName,
                    description: vault.org ? [item.name, vault.label].join(" · ") : item.name,
                    created: passkey.created.getTime(),
                }));
            }
        }
        ceremony.prompt?.postMessage(details);
    }

    private async _resume(ceremony: Ceremony, unlockId: string) {
        if (
            (await this._getUnlockId()) !== unlockId ||
            !this._pending.has(ceremony.token) ||
            this._app.account?.id !== ceremony.accountId
        ) {
            this._finish(ceremony, { status: "cancel" });
            return;
        }
        const available = await this._loadMatches(ceremony, unlockId);
        if (!available && (ceremony.request.operation === "create" || !(await this._isCurrent(ceremony)))) {
            this._finish(ceremony, { status: "native" });
            return;
        }
        this._sendDetails(ceremony);
    }

    private _sendError(ceremony: Ceremony) {
        if (this._pending.has(ceremony.token)) {
            try {
                ceremony.prompt?.postMessage({ error: true });
            } catch {
                this._finish(ceremony, { status: "cancel" });
            }
        }
    }

    private async _isCurrent(ceremony: Ceremony) {
        if (!this._pending.has(ceremony.token)) return false;
        const unlockId = await this._getUnlockId();
        return (
            unlockId !== undefined &&
            unlockId === ceremony.unlockId &&
            this._app.account?.id === ceremony.accountId &&
            this._pending.has(ceremony.token)
        );
    }

    private async _approve(ceremony: Ceremony, choice: unknown, itemName: unknown, vaultId: unknown) {
        if (!(await this._isCurrent(ceremony))) {
            this._finish(ceremony, { status: "cancel" });
            return;
        }
        const { request, origin, rpId } = ceremony;
        // Reuse the vault unlock for verification. _isCurrent binds approval and
        // delivery to that same live unlock, even if the vault locks and reopens.
        const verified = request.userVerification !== "discouraged";

        let result: CeremonyResult;
        let savedItem: SavedItem | undefined;
        let used: { item: VaultItem; passkey: Passkey } | undefined;
        if (typeof choice !== "string") throw new Error();
        if (request.operation === "create") {
            if (this._matches(ceremony).length) {
                this._finish(ceremony, { status: "duplicate" });
                return;
            }
            const name = typeof itemName === "string" ? itemName.trim() : "";
            if (!choice && !name) throw new Error();
            const match = choice
                ? this._destinations(rpId, request.userName).find((item) => item.id === choice)
                : undefined;
            const target = match
                ? { vaultId: match.vault.id, itemId: match.itemId }
                : !choice && typeof vaultId === "string"
                ? { vaultId, origin, name }
                : undefined;
            if (!target) throw new Error();
            const credential = await createPasskey(request, origin, rpId, verified, async (passkey) => {
                if (!(await this._isCurrent(ceremony))) throw new Error();
                savedItem = await savePasskey(this._app, passkey, target);
            });
            result = { status: "success", credential };
        } else {
            const match = this._matches(ceremony).find(({ id }) => id === choice);
            if (!match || !(await this._isCurrent(ceremony))) {
                this._finish(ceremony, { status: "cancel" });
                return;
            }
            used = match;
            const backedUp = match.vault.items.isPasskeySynced(match.item.id, match.passkey.credentialId);
            result = {
                status: "success",
                credential: await usePasskey(request, origin, match.passkey, { userVerified: verified, backedUp }),
            };
        }
        if (!(await this._isCurrent(ceremony))) {
            this._finish(ceremony, { status: "cancel" });
            return;
        }
        // Deliver the assertion before syncing. A failed usage write must not block sign-in.
        this._finish(ceremony, result, savedItem);
        if (used) {
            await this._app.updateLastUsed(used.item, used.passkey.credentialId);
            await this._app.syncAccount();
        }
    }

    private _finish(ceremony: Ceremony, result?: CeremonyResult, savedItem?: SavedItem) {
        if (!this._pending.delete(ceremony.token)) return;
        clearTimeout(ceremony.timer);
        clearTimeout(ceremony.popupTimer);
        if (savedItem && ceremony.prompt) {
            try {
                // The popup disconnects after receiving the saved item's ID and name.
                ceremony.prompt.postMessage({ savedItem });
            } catch {
                ceremony.prompt.disconnect();
            }
        } else {
            ceremony.prompt?.disconnect();
        }
        if (result) {
            try {
                ceremony.site.postMessage(result);
            } catch {
                // The requesting page may have navigated away.
            }
        }
    }
}
