import type { App } from "@padloc/core/src/app";
import type { Vault } from "@padloc/core/src/vault";

// A connection error leaves the cached vault usable. Only private vaults
// may rely on that cache since shared access could have been revoked.
export async function refreshCredentialVault(app: App, vault: Vault) {
    const shared = !!vault.org;
    try {
        const refreshed = await app.syncVault({ id: vault.id });
        return refreshed ? refreshed.id === vault.id && !refreshed.error : !shared;
    } catch {
        return false;
    }
}
