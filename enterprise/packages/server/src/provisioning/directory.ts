import {
    BasicProvisioner,
    BasicProvisionerConfig,
    DefaultAccountProvisioning,
    ProvisioningStatus,
} from "@padloc/core/src/provisioning";
import { ConfigParam } from "@padloc/core/src/config";
import { OrgID } from "@padloc/core/src/org";
import { Storage } from "@padloc/core/src/storage";
import { DirectoryGroup, DirectoryProvider, DirectorySubscriber, DirectoryUser } from "@padloc/core/src/directory";

export class DirectoryProvisionerConfig extends BasicProvisionerConfig {
    @ConfigParam("string[]")
    trustedOrgIds: OrgID[] = [];
}

export class DirectoryProvisioner extends BasicProvisioner implements DirectorySubscriber {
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
        for (const provider of providers) {
            provider.subscribe(this);
        }
    }

    userCreated(user: DirectoryUser, orgId: OrgID) {
        return this.userUpdated(user, orgId);
    }

    async userUpdated(user: DirectoryUser, orgId: OrgID) {
        if (this.trustedOrgIds.has(orgId) && user.email) {
            const accountProv = await this._getOrCreateAccountProvisioning({ email: user.email });
            accountProv.status = user.active ? ProvisioningStatus.Active : ProvisioningStatus.Suspended;
            await this.storage.save(accountProv);
        }
    }

    async userDeleted(user: DirectoryUser, orgId: OrgID) {
        if (this.trustedOrgIds.has(orgId) && user.email) {
            const accountProv = await this._getOrCreateAccountProvisioning({ email: user.email });
            return super.accountDeleted(accountProv);
        }
    }

    groupCreated(_group: DirectoryGroup, _orgId: string) {
        return Promise.resolve();
    }
    groupUpdated(_group: DirectoryGroup, _orgId: string, _previousName?: string) {
        return Promise.resolve();
    }
    groupDeleted(_group: DirectoryGroup, _orgId: string) {
        return Promise.resolve();
    }
}
