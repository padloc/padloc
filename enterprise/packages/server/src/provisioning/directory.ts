import {
    BasicProvisioner,
    BasicProvisionerConfig,
    DefaultAccountProvisioning,
    ProvisioningStatus,
} from "@padloc/core/src/provisioning";
import { ConfigParam } from "@padloc/core/src/config";
import { OrgID } from "@padloc/core/src/org";
import { Storage } from "@padloc/core/src/storage";
import { DirectoryProvider, DirectorySubscriber, DirectoryUser } from "@padloc/core/src/directory";

export class DirectoryProvisionerConfig extends BasicProvisionerConfig {
    @ConfigParam("string[]")
    trustedOrgIds: OrgID[] = [];
}

// This policy is called by the shared writer after validating Space ownership.
// It must never subscribe directly to a protocol adapter.
export type DirectoryAccountPolicy = Pick<DirectorySubscriber, "userUpdated" | "userDeleted">;

export class DirectoryProvisioner extends BasicProvisioner implements DirectoryAccountPolicy {
    private readonly trustedOrgIds: Set<OrgID>;

    constructor(
        public readonly storage: Storage,
        public readonly providers: DirectoryProvider[] = [],
        public readonly config: DirectoryProvisionerConfig = new DirectoryProvisionerConfig()
    ) {
        super(storage, config);
        // Only server-designated directories may manage accounts across the instance.
        this.trustedOrgIds = new Set(config.trustedOrgIds.map((id) => id.trim()).filter(Boolean));
        if (!this.trustedOrgIds.size) {
            console.warn(
                "Directory account provisioning is disabled. Set PL_PROVISIONING_DIRECTORY_TRUSTED_ORG_IDS to enable it. Organization sync remains available."
            );
        }
        this.config.default = new DefaultAccountProvisioning({
            status: ProvisioningStatus.Unprovisioned,
            statusLabel: "Access Denied",
            statusMessage: "You currently don't have access to this service. Please contact the service administrator.",
        });
    }

    async userUpdated(user: DirectoryUser, orgId: OrgID) {
        if (this.trustedOrgIds.has(orgId) && user.email) {
            const accountProv = await this._getOrCreateAccountProvisioning({ email: user.email });
            const status = user.active ? ProvisioningStatus.Active : ProvisioningStatus.Suspended;
            if (accountProv.status === status) return;
            accountProv.status = status;
            await this.storage.save(accountProv);
        }
    }

    async userDeleted(user: DirectoryUser, orgId: OrgID) {
        if (this.trustedOrgIds.has(orgId) && user.email) {
            const accountProv = await this._getOrCreateAccountProvisioning({ email: user.email });
            // Removing access must never cascade into deleting owned Space policies.
            if (accountProv.orgs.length) {
                accountProv.status = ProvisioningStatus.Suspended;
                await this.storage.save(accountProv);
            } else await this.storage.delete(accountProv);
        }
    }
}
