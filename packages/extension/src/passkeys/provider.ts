import type { App } from "@padloc/core/src/app";
import { Field, FieldType, VaultItem } from "@padloc/core/src/item";
import browser, { Runtime } from "webextension-polyfill";
import { createPasskey, usePasskey } from "./credential";
import {
    ApprovalDetails,
    approvalPortPrefix,
    approvalPopupPath,
    CeremonyResult,
    ceremonyPort,
    ceremonyTimeout,
    isPasskeyRequest,
    PasskeyRequest,
    relyingParty,
} from "./protocol";

interface Ceremony {
    token: string;
    tabId: number;
    site: Runtime.Port;
    origin: string;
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
        private _app: App,
        private _run: <T>(fn: () => Promise<T>) => Promise<T>,
        private _getUnlockId: () => Promise<string | undefined>
    ) {}

    connect(port: Runtime.Port) {
        if (port.sender?.id !== browser.runtime.id) return;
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
        const sender = site.sender as
            | (Runtime.MessageSender & { origin?: string; documentLifecycle?: string })
            | undefined;
        const tabId = sender?.tab?.id;
        const origin = sender?.origin;
        if (
            tabId === undefined ||
            !origin ||
            sender?.documentLifecycle !== "active" ||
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
        const available = await this._run(async () => {
            if (!this._pending.has(ceremony.token)) return false;
            const unlockId = await this._getUnlockId();
            if (!this._app.state.loggedIn || !this._app.account) return false;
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
        const tab = await browser.tabs.get(ceremony.tabId);
        const sourceWindow = tab.windowId === undefined ? undefined : await browser.windows.get(tab.windowId);
        if (
            !tab.active ||
            !sourceWindow?.focused ||
            sourceWindow.id === undefined ||
            !this._pending.has(ceremony.token)
        ) {
            this._finish(ceremony, { status: "native" });
            return;
        }

        const tabId = ceremony.tabId;
        this._openingTabs.add(tabId);
        try {
            await browser.action.setPopup({ tabId, popup: approvalPopupPath(ceremony.token) });
            const active = (await browser.tabs.get(tabId)).active;
            if (!this._pending.has(ceremony.token)) return;
            if (!active) {
                this._finish(ceremony, { status: "native" });
                return;
            }
            // Opening the popup can wait on its initialization. Do this outside
            // the app queue used to serve popup requests.
            await browser.action.openPopup({ windowId: sourceWindow.id });
            if (!ceremony.prompt && this._pending.has(ceremony.token)) {
                ceremony.popupTimer = setTimeout(() => this._finish(ceremony, { status: "native" }), 8000);
            }
        } finally {
            await browser.action.setPopup({ tabId, popup: "popup.html" }).catch(() => {});
            this._openingTabs.delete(tabId);
        }
    }

    private async _loadMatches(ceremony: Ceremony, unlockId: string) {
        if (!this._pending.has(ceremony.token) || this._app.account?.id !== ceremony.accountId) return false;
        ceremony.unlockId = unlockId;
        await this._app.syncVault({ id: this._app.account!.mainVault.id });
        if (!(await this._isCurrent(ceremony))) return false;
        const vault = this._app.mainVault;
        return (
            !!vault &&
            (ceremony.request.operation === "create"
                ? this._app.isEditable(vault)
                : this._matchingItems(ceremony).length > 0)
        );
    }

    private _matchingItems({ rpId, request }: Ceremony): VaultItem[] {
        const vault = this._app.mainVault;
        if (!vault) return [];
        const ids = request.operation === "create" ? request.excludeCredentials : request.allowCredentials;
        return [...vault.items].filter(
            ({ passkey }) =>
                passkey?.rpId === rpId &&
                ((request.operation === "get" && !ids.length) || ids.includes(passkey.credentialId))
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
            port.sender?.url?.split("#")[0] !== browser.runtime.getURL(approvalPopupPath(token))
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
                        : this._approve(ceremony, message.itemId)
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
            accounts: !unlockId
                ? []
                : request.operation === "create"
                ? [{ id: "", name: request.userName }]
                : this._matchingItems(ceremony).map(({ id, passkey }) => ({ id, name: passkey!.userName })),
        };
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

    private async _approve(ceremony: Ceremony, itemId: unknown) {
        if (!(await this._isCurrent(ceremony))) {
            this._finish(ceremony, { status: "cancel" });
            return;
        }
        const { request, origin, rpId } = ceremony;
        // This prototype reuses verification from the vault unlock. The
        // ceremony must still belong to that same unlock when we respond.
        const verified = request.userVerification !== "discouraged";

        let result: CeremonyResult;
        let createdItemId: string | undefined;
        if (request.operation === "create") {
            if (this._matchingItems(ceremony).length) {
                this._finish(ceremony, { status: "duplicate" });
                return;
            }
            const { passkey, credential } = await createPasskey(request, origin, rpId, verified);
            if (!(await this._isCurrent(ceremony))) return;
            const item = new VaultItem({
                id: crypto.randomUUID(),
                name: rpId + " passkey",
                fields: [
                    new Field({ type: FieldType.Username, name: "Username", value: passkey.userName }),
                    new Field({ type: FieldType.Url, name: "Website", value: origin }),
                ],
                passkey,
                updatedBy: this._app.account!.id,
            });
            await this._savePasskey(item);
            createdItemId = item.id;
            result = { status: "success", credential };
        } else {
            const passkey = this._matchingItems(ceremony).find(({ id }) => id === itemId)?.passkey;
            if (!passkey || !(await this._isCurrent(ceremony))) {
                this._finish(ceremony, { status: "cancel" });
                return;
            }
            result = { status: "success", credential: await usePasskey(request, origin, passkey, verified) };
        }
        if (await this._isCurrent(ceremony)) {
            this._finish(ceremony, result, createdItemId);
        } else {
            this._finish(ceremony, { status: "cancel" });
        }
    }

    private async _savePasskey(item: VaultItem) {
        const vault = this._app.mainVault;
        if (!vault || !this._app.isEditable(vault)) throw new Error();
        const { passkeyFormat } = vault;
        vault.items.update(item);
        try {
            await this._app.saveVault(vault);
            await this._app.syncVault({ id: vault.id });
            const current = this._app.mainVault;
            if (!current?.items.get(item.id) || current.items.changeSnapshot().has(item.id)) throw new Error();
        } catch (error) {
            const current = this._app.mainVault;
            if (current?.items.get(item.id)) {
                current.items.remove(item);
                current.passkeyFormat = passkeyFormat;
                await this._app.saveVault(current);
            }
            throw error;
        }
    }

    private _finish(ceremony: Ceremony, result?: CeremonyResult, createdItemId?: string) {
        if (!this._pending.delete(ceremony.token)) return;
        clearTimeout(ceremony.timer);
        clearTimeout(ceremony.popupTimer);
        if (createdItemId && ceremony.prompt) {
            try {
                // The popup disconnects after receiving the saved item ID.
                ceremony.prompt.postMessage({ createdItemId });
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
