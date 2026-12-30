import browser from "webextension-polyfill";
import { App } from "@padloc/core/src/app";
import { base64ToBytes } from "@padloc/core/src/encoding";
import { uuid } from "@padloc/core/src/util";
import { isValidUnlockState, lockDeadline, UnlockStateStore, UnlockState } from "./unlock-state";
import { ExtensionSessionStorage } from "../lib/storage";

// Called only by the serialized worker queue. Cancel pending operations
// before destroying the session, including on an expired restore.
export class VaultSession {
    private readonly store = new UnlockStateStore(new ExtensionSessionStorage(), browser.alarms);
    constructor(
        private app: App,
        private cancel: (all: boolean) => Promise<void>,
        private update: () => Promise<void>
    ) {}
    // A view handoff or a menu binding needs only the current id. It must
    // neither restore vault contents nor extend the idle deadline.
    async currentId() {
        const state = await this.store.read();
        return state && isValidUnlockState(state, this.app.account?.id) ? state.unlockId : undefined;
    }

    async restore(): Promise<UnlockState | null> {
        const unlockState = await this.store.read();
        if (!unlockState) {
            if (!this.app.state.locked) {
                await this.lock(false);
            }
            return null;
        }
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this.lock(false);
            return null;
        }
        try {
            if (this.app.state.locked) {
                // The popup already synchronizes. Restoring a worker must not
                // start a second sync that could race a lock or a popup save.
                await this.app.unlockWithMasterKey(base64ToBytes(unlockState.masterKey), false);
            }
            // Crypto/storage operations can outlast the deadline too.
            if (!isValidUnlockState(unlockState, this.app.account?.id)) {
                await this.lock(false);
                return null;
            }
        } catch (e) {
            await this.lock(false);
            return null;
        }
        await this.store.schedule(unlockState);
        return unlockState;
    }

    async lock(includeLockedRequests = true) {
        await this.cancel(includeLockedRequests);
        await this.store.clear();
        await this.app.lock();
        await browser.runtime.sendMessage({ type: "unlockStateCleared" }).catch(() => {});
        await this.update();
    }

    async remember(accountId: string, masterKey: string) {
        const unlockState = new UnlockState({
            unlockId: await uuid(),
            accountId,
            masterKey,
            lastActivity: Date.now(),
            expiresAt: null,
        });
        if (!(await this.touch(unlockState))) return;
        await this.update();
        return unlockState.unlockId;
    }

    async touch(unlockState: UnlockState) {
        // An awaited browser API can resume after sleep, past the old deadline.
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this.lock();
            return null;
        }
        unlockState.lastActivity = Date.now();
        unlockState.expiresAt = lockDeadline(this.app.settings, unlockState.lastActivity);
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this.lock();
            return null;
        }
        await this.store.write(unlockState);
        if (!isValidUnlockState(unlockState, this.app.account?.id)) {
            await this.lock();
            return null;
        }
        return unlockState;
    }

    async reload() {
        await this.app.load(false);
        const unlockState = await this.restore();
        if (unlockState) {
            unlockState.expiresAt = lockDeadline(this.app.settings, unlockState.lastActivity);
            if (!isValidUnlockState(unlockState, this.app.account?.id)) {
                await this.lock();
            } else {
                await this.store.write(unlockState);
            }
        }
    }
}
