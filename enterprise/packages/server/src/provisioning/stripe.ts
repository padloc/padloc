import { legacyPlanStyles, stripeStyles } from "./stripe-styles";
import Stripe from "stripe";
import { Storage } from "@padloc/core/src/storage";
import { readBody } from "@padloc/server/src/transport/http";
import { ConfigParam } from "@padloc/core/src/config";
import {
    AccountFeatures,
    AccountQuota,
    RichContent,
    OrgQuota,
    ProvisioningStatus,
    OrgProvisioning,
    OrgFeatures,
    BasicProvisioner,
    AccountProvisioning,
    Provisioning,
    BasicProvisionerConfig,
} from "@padloc/core/src/provisioning";
import { uuid } from "@padloc/core/src/util";
import { Org, OrgInfo } from "@padloc/core/src/org";
import { createServer, IncomingMessage, ServerResponse } from "http";
import { getCryptoProvider } from "@padloc/core/src/platform";
import { base64ToBytes, bytesToBase64, stringToBytes } from "@padloc/core/src/encoding";
import { HMACKeyParams, HMACParams } from "@padloc/core/src/crypto";
import { URLSearchParams } from "url";
import { Account } from "@padloc/core/src/account";
import { Session } from "@padloc/core/src/session";

export class StripeProvisionerConfig extends BasicProvisionerConfig {
    @ConfigParam("string", true)
    secretKey!: string;

    @ConfigParam()
    publicKey!: string;

    @ConfigParam()
    url: string = "";

    @ConfigParam("number")
    port: number = 4000;

    @ConfigParam("string", true)
    portalSecret!: string;

    @ConfigParam("string", true)
    webhookSecret?: string;

    @ConfigParam("number")
    urlsExpireAfter: number = 48 * 60 * 60;

    @ConfigParam("number")
    forceSyncAfter: number = 24 * 60 * 60;

    @ConfigParam("string[]")
    disableBillingOn = ["ios", "android"];
}

enum Tier {
    Free = "free",
    Premium = "premium",
    Family = "family",
    Team = "team",
    Business = "business",
}

enum PortalAction {
    UpdateSubscription = "update_subscription",
    CancelSubscription = "cancel_subscription",
    ManageSubscription = "manage_subscription",
    ManageSeats = "manage_seats",
    ReactivateSubscription = "reactivate_subscription",
    UpdateBillingInfo = "update_billing_info",
    AddPaymentMethod = "add_payment_method",
    ViewInvoices = "view_invoices",
    ViewPaymentMethods = "view_payment_methods",
}

type BillingInterval = "month" | "year";
const billingPageVersion = 51;
const cardBrands = new Map([
    ["amex", "American Express"],
    ["cartes_bancaires", "Cartes Bancaires"],
    ["diners", "Diners Club"],
    ["discover", "Discover"],
    ["eftpos_au", "eftpos"],
    ["jcb", "JCB"],
    ["link", "Link"],
    ["mastercard", "Mastercard"],
    ["unionpay", "UnionPay"],
    ["visa", "Visa"],
]);
const organizationTiers = [Tier.Family, Tier.Team, Tier.Business];

// Noop tag used for syntax highlighting
const html = (strings: TemplateStringsArray, ...keys: any[]): string => {
    return strings.slice(0, strings.length - 1).reduce((p, s, i) => p + s + keys[i], "") + strings[strings.length - 1];
};

export class StripeProvisioner extends BasicProvisioner {
    private _stripe: Stripe;
    private _products = new Map<
        string,
        { product: Stripe.Product; tier: Tier; priceAnnual?: Stripe.Price; priceMonthly?: Stripe.Price }
    >();
    private _tiers = {
        [Tier.Free]: {
            order: 0,
            name: "Free",
            icon: "user",
            description: "Simple and straightforward password management and secure data storage.",
            minSeats: undefined,
            maxSeats: undefined,
            features: [
                "Unlimited storage",
                "Unlimited devices",
                "Passkey support",
                "Full end-to-end encryption",
                "Sync automatically between devices.",
            ],
        },
        [Tier.Premium]: {
            order: 1,
            name: "Premium",
            icon: "favorite",
            description: "End-to-end encrypted file storage, rich notes and more.",
            minSeats: undefined,
            maxSeats: undefined,
            features: [
                "Everything in Free",
                "Multi-factor authentication",
                "1 GB encrypted file storage",
                "Security report",
                "Built-in authenticator",
                "Rich text notes with Markdown",
            ],
        },
        [Tier.Family]: {
            order: 2,
            name: "Family",
            icon: "members",
            description: "Securely share secrets with family and friends.",
            minSeats: 5,
            maxSeats: 10,
            features: ["Everything in Premium", "Up to 5 shared vaults", "1 GB encrypted file storage"],
        },
        [Tier.Team]: {
            order: 3,
            name: "Team",
            icon: "group",
            description: "Powerful collaborative password management and shared data storage.",
            minSeats: 2,
            maxSeats: 50,
            features: [
                "All Premium features",
                "5 GB encrypted file storage",
                "Up to 20 shared vaults",
                "Up to 10 groups",
            ],
        },
        [Tier.Business]: {
            order: 4,
            name: "Business",
            icon: "org",
            description: "Automatic provisioning and advanced features for growing organisations.",
            minSeats: 10,
            maxSeats: 200,
            features: [
                "All Team features",
                "20 GB encrypted file storage",
                "Up to 50 shared vaults",
                "Up to 20 groups",
                "Directory sync and automatic provisioning",
            ],
        },
    };

    constructor(public readonly config: StripeProvisionerConfig, public readonly storage: Storage) {
        super(storage);
        this._stripe = new Stripe(config.secretKey, { apiVersion: "2020-08-27" });
    }

    async init() {
        if (!this.config.portalSecret) {
            this.config.portalSecret = bytesToBase64(await getCryptoProvider().generateKey(new HMACKeyParams()));
        }

        await this._loadPlans();
        await this._startServer();
    }

    async accountDeleted(params: { email: string; accountId?: string }): Promise<void> {
        const { account } = await this.getProvisioning(params);

        if (account.metaData?.customer) {
            try {
                await this._stripe.customers.del(account.metaData.customer.id);
            } catch (e) {
                // If the customer is already gone we can ignore the error
                if (e.code !== "resource_missing") {
                    throw e;
                }
            }
            delete account.metaData.customer;
        }

        await super.accountDeleted(params);
    }

    async accountEmailChanged(params: {
        prevEmail: string;
        newEmail: string;
        accountId?: string | undefined;
    }): Promise<void> {
        await super.accountEmailChanged(params);
        const provisioning = await this.getProvisioning({ email: params.newEmail, accountId: params.accountId });
        const customer = await this._getCustomer(provisioning.account);

        // If the billing email and account email where the same before, automatically update the
        // billing email as well.
        if (customer.email === params.prevEmail && customer.email !== params.newEmail) {
            await this._stripe.customers.update(customer.id, { email: params.newEmail });
        }

        await this._syncBilling(provisioning);
    }

    async orgDeleted(org: OrgInfo): Promise<void> {
        await super.orgDeleted(org);

        const provisioning = org.owner && (await this.getProvisioning(org.owner));
        if (!provisioning) {
            return;
        }
        const { tier } = this._getSubscriptionInfo(provisioning.account.metaData.customer);

        if ([Tier.Business, Tier.Team, Tier.Family].includes(tier)) {
            await this._setTier(provisioning, Tier.Premium);
            await this._syncBilling(provisioning);
        }
    }

    async getProvisioning(opts: { email: string; accountId?: string | undefined }, session?: Session) {
        let provisioning = await super.getProvisioning(opts);
        if (
            provisioning.account.accountId &&
            (!provisioning.account.metaData?.customer ||
                provisioning.account.metaData.billingPageVersion !== billingPageVersion ||
                !provisioning.account.metaData.lastSync ||
                provisioning.account.metaData.lastSync < Date.now() - this.config.forceSyncAfter * 1000)
        ) {
            await this._syncBilling(provisioning);
        }

        provisioning = await super.getProvisioning(opts);

        // Ownership can change between billing syncs, including when a frozen org is deleted.
        provisioning.account.features.createOrg.hidden = provisioning.account.orgs.length > 0;

        // If there's a "premium feature" disabled, try to get an org's features instead
        for (const orgProvisioning of provisioning.orgs) {
            provisioning.account.features.attachments.disabled =
                provisioning.account.features.attachments.disabled && orgProvisioning.features.attachments.disabled;
            provisioning.account.features.totpField.disabled =
                provisioning.account.features.totpField.disabled && orgProvisioning.features.totpField.disabled;
            provisioning.account.features.notesField.disabled =
                provisioning.account.features.notesField.disabled && orgProvisioning.features.notesField.disabled;
            provisioning.account.features.itemHistory.disabled =
                provisioning.account.features.itemHistory.disabled && orgProvisioning.features.itemHistory.disabled;
            provisioning.account.features.securityReport.disabled =
                provisioning.account.features.securityReport.disabled &&
                orgProvisioning.features.securityReport.disabled;
            // `manageAuthenticators` doesn't exist on `OrgFeatures`, so we'll activate it
            // as long as the user is member of at least one org.
            provisioning.account.features.manageAuthenticators.disabled = false;
        }

        if (!provisioning.account.features.attachments.disabled && !provisioning.account.quota.storage) {
            provisioning.account.quota.storage = 1000;
        }

        const platform = session?.device?.platform?.toLowerCase() || "";
        const runtime = session?.device?.runtime;
        if (runtime === "cordova" && this.config.disableBillingOn.includes(platform)) {
            provisioning.account.billingPage = undefined;
            for (const feature of Object.values(provisioning.account.features)) {
                if (feature.disabled) {
                    feature.message = {
                        type: "html",
                        content: html`
                            <div style="max-width: 20em">
                                <div class="large text-centering semibold">
                                    <pl-icon icon="forbidden" class="inline"></pl-icon> Feature Not Available
                                </div>
                                <div class="top-margined">
                                    This feature is not available on this platform yet. Please use the
                                    <a href="https://web.padloc.app">web app</a> instead!
                                </div>
                            </div>
                        `,
                    };
                    feature.actionUrl = "https://web.padloc.app";
                    feature.actionLabel = "Open Web App";
                }
            }
        }

        return provisioning;
    }

    async orgOwnerChanged(
        org: OrgInfo,
        prevOwner: { email: string; id: string },
        newOwner: { email: string; id: string }
    ): Promise<void> {
        await super.orgOwnerChanged(org, prevOwner, newOwner);

        const [prevOwnerProv, newOwnerProv] = await Promise.all([
            this.getProvisioning(prevOwner),
            this.getProvisioning(newOwner),
        ]);

        const { tier } = this._getSubscriptionInfo(prevOwnerProv.account.metaData.customer);

        if ([Tier.Business, Tier.Team, Tier.Family].includes(tier)) {
            await this._setTier(prevOwnerProv, Tier.Premium);
        }

        await Promise.all([this._syncBilling(prevOwnerProv), this._syncBilling(newOwnerProv)]);
    }

    private async _setTier(provisioning: Provisioning, tier: Tier): Promise<void> {
        const { subscription, price } = this._getSubscriptionInfo(provisioning.account.metaData.customer);

        if (subscription) {
            const premium = this._getProduct(tier)!;
            const newPrice = price?.recurring?.interval === "month" ? premium.priceMonthly : premium.priceAnnual;
            await this._stripe.subscriptions.update(subscription.id, {
                cancel_at_period_end: false,
                proration_behavior: "create_prorations",
                items: [
                    {
                        id: subscription.items.data[0].id,
                        price: newPrice!.id,
                    },
                ],
            });
        }
    }

    private _getProduct(tier: Tier) {
        return [...this._products.values()].find((entry) => entry.tier === tier);
    }

    private _getSubscriptionInfo(customer: Stripe.Customer) {
        const subscription = customer.subscriptions?.data[0] || null;
        const item = subscription?.items.data[0];
        const prod = (item && this._products.get(item.price.product as string)) || {
            tier: Tier.Free,
            product: null,
        };
        const tierInfo = this._tiers[prod.tier];
        const seatPriceId =
            subscription &&
            !subscription.cancel_at_period_end &&
            subscription.items.data.length === 1 &&
            (tierInfo.maxSeats ?? 1) > 1
                ? item?.price.id
                : undefined;
        return {
            ...prod,
            seatPriceId,
            subscription,
            item,
            tierInfo,
            price: item?.price,
        };
    }

    private async _loadPlans() {
        this._products.clear();
        for await (const price of this._stripe.prices.list({ active: true, expand: ["data.product"] })) {
            const product = price.product as Stripe.Product;
            const tier = product.metadata.tier as Tier | undefined;
            if (
                !price.recurring ||
                price.recurring.interval_count !== 1 ||
                !["month", "year"].includes(price.recurring.interval)
            )
                continue;
            if (!tier) {
                continue;
            }

            if (!this._products.has(product.id)) {
                this._products.set(product.id, {
                    tier,
                    product,
                });
            }

            this._products.get(product.id)![price.recurring?.interval === "month" ? "priceMonthly" : "priceAnnual"] =
                price;
        }
    }

    private async _getCustomer({ email, accountId, metaData }: AccountProvisioning, fetch = false) {
        let customer = metaData?.customer as Stripe.Customer | Stripe.DeletedCustomer | undefined;

        // Refresh customer
        if (customer && fetch) {
            customer = await this._stripe.customers.retrieve(customer.id, {
                expand: ["subscriptions", "tax_ids"],
            });
        }

        // Try to find customer with same email address that isn't assoziated with a different account or org
        if (!customer || customer.deleted) {
            const existingCustomers = await this._stripe.customers.list({
                email,
                expand: ["data.subscriptions", "data.tax_ids"],
            });
            customer = existingCustomers.data.find((c) => !c.metadata.account || c.metadata.account === accountId);
        }

        // Create a new customer
        if (!customer || customer.deleted) {
            const account = accountId ? await this.storage.get(Account, accountId).catch(() => null) : null;
            customer = await this._stripe.customers.create({
                email,
                name: account?.name,
                metadata: {
                    account: accountId!,
                },
            });
        }

        return customer;
    }

    private _getAccountQuota(tier: Tier) {
        switch (tier) {
            case Tier.Free:
                return new AccountQuota({
                    vaults: 1,
                    storage: 0,
                });
            default:
                return new AccountQuota({
                    vaults: 1,
                    storage: 1000,
                });
        }
    }

    private async _getUpgradeMessage(
        account: AccountProvisioning,
        tiers: Tier[],
        featureName: string,
        allowUpdate = true,
        highlightFeature?: string
    ): Promise<RichContent> {
        return {
            styles: stripeStyles,
            type: "html",
            content: html`
                <div class="plan-picker">
                    <p>
                        <strong>${featureName}</strong> is not available in your current plan. Please choose a
                        compatible plan to enable this feature.
                    </p>
                    ${allowUpdate ? "" : html`<p class="small">Only the organization owner can change plans.</p>`}
                    ${await this._renderPlans(tiers, account, allowUpdate, highlightFeature)}
                </div>
            `,
        };
    }

    private async _getAccountFeatures(tier: Tier, account: AccountProvisioning) {
        const features = new AccountFeatures();

        if (tier === Tier.Free) {
            features.manageAuthenticators.disabled = true;
            features.manageAuthenticators.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "Multi-factor authentication",
                true,
                "Multi-Factor Authentication"
            );
            features.attachments.disabled = true;
            features.attachments.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "File storage",
                true,
                "File Storage"
            );
            features.totpField.disabled = true;
            features.totpField.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "Built-in authenticator",
                true,
                "Authenticator"
            );
            features.notesField.disabled = true;
            features.notesField.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "Rich text editing",
                true,
                "Rich text notes with Markdown"
            );
            features.securityReport.disabled = true;
            features.securityReport.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "Security Report",
                true,
                "Security Report"
            );
            features.itemHistory.disabled = true;
            features.itemHistory.message = await this._getUpgradeMessage(
                account,
                [Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                "Item history",
                true,
                "Item history"
            );
        }

        if (!organizationTiers.includes(tier)) {
            features.createOrg.disabled = true;
            features.createOrg.message = await this._getUpgradeMessage(
                account,
                organizationTiers,
                "Creating an organization"
            );
        }

        return features;
    }

    private _getOrgQuota(customer: Stripe.Customer) {
        const { item, tier } = this._getSubscriptionInfo(customer);

        switch (tier) {
            case Tier.Family:
                return new OrgQuota({
                    members: item?.quantity || 1,
                    vaults: 5,
                    groups: 0,
                    storage: 1000,
                });
            case Tier.Team:
                return new OrgQuota({
                    members: item?.quantity || 1,
                    vaults: 20,
                    groups: 10,
                    storage: 5000,
                });
            case Tier.Business:
                return new OrgQuota({
                    members: item?.quantity || 1,
                    vaults: 50,
                    groups: 20,
                    storage: 5000,
                });
            default:
                return new OrgQuota({
                    members: 1,
                    vaults: 0,
                    groups: 0,
                    storage: 0,
                });
        }
    }

    private async _getOrgFeatures(account: AccountProvisioning, tier: Tier, quota: OrgQuota, org?: Org | null) {
        const features = new OrgFeatures();

        switch (tier) {
            case Tier.Family:
                features.addGroup.hidden = true;
                features.addGroup.disabled = true;
                features.directorySync.hidden = true;
                features.directorySync.disabled = true;
                break;
            case Tier.Team:
                features.directorySync.hidden = false;
                features.directorySync.disabled = true;
                features.directorySync.message = await this._getUpgradeMessage(
                    account,
                    [Tier.Business],
                    "Directory sync",
                    false,
                    "Directory Sync"
                );
                features.directorySync.messageOwner = await this._getUpgradeMessage(
                    account,
                    [Tier.Business],
                    "Directory sync",
                    true,
                    "Directory Sync"
                );
                break;
        }

        if (org) {
            if (org.members.length >= (this._tiers[tier]?.maxSeats || 0)) {
                features.addMember.disabled = true;
                features.addMember.message = await this._getUpgradeMessage(
                    account,
                    [Tier.Team, Tier.Business],
                    "Adding more organization members",
                    false
                );
                features.addMember.messageOwner = await this._getUpgradeMessage(
                    account,
                    [Tier.Team, Tier.Business],
                    "Adding more organization members",
                    true
                );
            } else if (quota.members !== -1 && org?.members.length >= quota.members) {
                features.addMember.disabled = true;
                features.addMember.message = {
                    type: "plain",
                    content:
                        "You have reached your member limit. Please ask the organization owner to increase the number of seats in your subscription!",
                };
                features.addMember.messageOwner = {
                    type: "html",
                    content: html`
                        <div style="max-width: 20em;">
                            <h1 class="text-centering">Additional Seats Required</h1>
                            <div class="margined">
                                You have reached your member limit. Please increase the number of seats in your
                                subscription!
                            </div>
                            <a href="${await this._getPortalUrl(account, PortalAction.UpdateSubscription, tier)}">
                                <button class="primary text-centering fill-horizontally">Add Seats</button>
                            </a>
                        </div>
                    `,
                };
            }
            if (quota.groups !== -1 && org?.groups.length >= quota.groups) {
                features.addGroup.disabled = true;
                features.addGroup.message = await this._getUpgradeMessage(
                    account,
                    [Tier.Team, Tier.Business],
                    "Adding more groups",
                    false,
                    "Groups"
                );
                features.addGroup.messageOwner = await this._getUpgradeMessage(
                    account,
                    [Tier.Team, Tier.Business],
                    "Adding more groups",
                    true,
                    "Groups"
                );
            }
            if (quota.vaults !== -1 && org?.vaults.length >= quota.vaults) {
                features.addVault.disabled = true;
                features.addVault.message = await this._getUpgradeMessage(
                    account,
                    [Tier.Family, Tier.Team, Tier.Business],
                    "Adding more vaults",
                    false,
                    "Vaults"
                );
                features.addVault.messageOwner = await this._getUpgradeMessage(
                    account,
                    [Tier.Family, Tier.Team, Tier.Business],
                    "Adding more vaults",
                    true,
                    "Vaults"
                );
            }
        }

        return features;
    }

    private async _getOrgProvisioning(
        account: AccountProvisioning,
        customer: Stripe.Customer,
        existing?: OrgProvisioning
    ) {
        const { tier, subscription } = this._getSubscriptionInfo(customer);

        const org = existing && (await this.storage.get(Org, existing.orgId).catch(() => null));
        const quota = this._getOrgQuota(customer);

        const provisioning = new OrgProvisioning({
            orgId: existing?.orgId || (await uuid()),
            orgName:
                org?.name ||
                (tier === Tier.Family
                    ? "Family"
                    : tier === Tier.Team
                    ? "My Team"
                    : tier === Tier.Business
                    ? "My Business"
                    : "My Org"),
            owner: {
                email: account.email,
                accountId: account.accountId,
            },
            autoCreate: !org,
            quota,
            features: await this._getOrgFeatures(account, tier, quota, org),
        });

        let reason: string;
        let resolution: string;
        if (!organizationTiers.includes(tier)) {
            reason = `The ${this._tiers[tier].name} plan doesn't support sharing data through organizations.`;
            resolution =
                subscription?.status === "unpaid"
                    ? "Pay the outstanding invoice, then switch to Family, Team, or Business to unfreeze the organization."
                    : "Switch to Family, Team, or Business to unfreeze the organization.";
        } else if (!subscription || subscription.status === "canceled") {
            reason = "The organization's subscription has ended.";
            resolution = "Renew the subscription to unfreeze the organization.";
        } else if (subscription.status === "unpaid") {
            reason = "The last subscription payment failed.";
            resolution = "Review the billing details and pay the outstanding invoice to unfreeze the organization.";
        } else if (org && org.members.length > quota.members) {
            reason = "This organization has more members than seats.";
            resolution = "Add seats or remove members to bring the organization within its seat limit.";
        } else if (org && org.groups.length > quota.groups) {
            reason = "This organization exceeds the plan's group limit.";
            resolution = "Switch to a plan that supports more groups or remove groups to stay within the limit.";
        } else if (org && org.vaults.length > quota.vaults) {
            reason = "This organization exceeds the plan's vault limit.";
            resolution = "Switch to a plan that supports more vaults or remove vaults to stay within the limit.";
        } else {
            provisioning.status = ProvisioningStatus.Active;
            return provisioning;
        }

        provisioning.status = ProvisioningStatus.Frozen;
        provisioning.statusMessage = [
            reason,
            "While the organization is frozen, shared vaults are read-only. Members can still view items they have access to, but they can't add, edit, or delete items.",
            resolution,
        ].join("\n\n");

        return provisioning;
    }

    protected async _syncBilling({ account, orgs }: Provisioning) {
        const customer = await this._getCustomer(account, true);
        const { subscription, tier } = this._getSubscriptionInfo(customer);
        const paymentMethods = (await this._stripe.customers.listPaymentMethods(customer.id, { type: "card" })).data;
        const latestInvoice =
            subscription &&
            (await this._stripe.invoices.retrieve(subscription.latest_invoice as string, {
                expand: ["payment_intent", "lines.data.price.product"],
            }));

        switch (subscription?.status) {
            case "canceled":
            case "incomplete":
            case "incomplete_expired":
            case "past_due":
            case "unpaid":
                account.status = ProvisioningStatus.Frozen;
                account.actionLabel = "Learn More";
                account.actionUrl = "https://padloc.app/help/"; // TODO: Point to specific article/section
                break;
            default:
                account.status = ProvisioningStatus.Active;
                account.actionLabel = "";
                account.actionUrl = "";
        }

        if (!account.metaData) {
            account.metaData = {};
        }
        account.metaData.customer = customer;
        account.metaData.paymentMethods = paymentMethods;
        account.metaData.latestInvoice = latestInvoice;

        if (subscription?.status === "trialing" && !account.metaData.firstTrialStarted) {
            account.metaData.firstTrialStarted = Date.now();
        }

        // Both selectors read the current plan from account.metaData.customer.
        account.quota = this._getAccountQuota(tier);
        account.features = await this._getAccountFeatures(tier, account);
        account.billingPage = await this._renderBillingPage(account, paymentMethods, latestInvoice);

        const existingOrg = orgs.find((o) => o.owner.email === account.email);

        if (existingOrg || organizationTiers.includes(tier)) {
            const org = await this._getOrgProvisioning(account, customer, existingOrg);
            await this.storage.save(org);
            account.orgs = [org.id];
        }

        account.metaData.billingPageVersion = billingPageVersion;
        account.metaData.lastSync = Date.now();

        await this.storage.save(account);
    }

    private async _getStripeUrl(
        customer: Stripe.Customer,
        action?: PortalAction,
        tier?: Tier,
        interval?: BillingInterval
    ) {
        const { subscription, seatPriceId } = this._getSubscriptionInfo(customer);

        // A stale cancellation link must never start checkout.
        if (action === PortalAction.CancelSubscription && (!subscription || subscription.cancel_at_period_end)) {
            return null;
        }
        if (action === PortalAction.UpdateSubscription && !subscription) {
            if (!tier) return null;
            const tierInfo = this._tiers[tier];
            const product = this._getProduct(tier);
            const price = interval === "year" ? product?.priceAnnual : product?.priceMonthly;

            if (!price) {
                return null;
            }

            const session = await this._stripe.checkout.sessions.create({
                customer: customer.id,
                cancel_url: `${this.config.url}/callback`,
                success_url: `${this.config.url}/callback`,
                mode: "subscription",
                payment_method_types: ["card"],
                line_items: [
                    {
                        price: price.id,
                        adjustable_quantity:
                            tierInfo.minSeats || tierInfo.maxSeats
                                ? {
                                      enabled: true,
                                      minimum: Math.max(tierInfo.minSeats),
                                      maximum: tierInfo.maxSeats,
                                  }
                                : undefined,
                        quantity: tierInfo.minSeats || 1,
                    },
                ],
                subscription_data: {
                    trial_period_days: 30,
                },
                automatic_tax: {
                    enabled: true,
                },
                tax_id_collection: {
                    enabled: true,
                },
                customer_update: {
                    name: "auto",
                    address: "auto",
                    shipping: "never",
                },
            });
            return session.url;
        }

        const flowData = this._getPortalFlow(action, tier, subscription, interval);
        // Stripe 8 forwards flow_data even though its session types predate portal flows.
        const params = {
            customer: customer.id,
            return_url: `${this.config.url}/callback`,
            ...(flowData && { flow_data: flowData }),
        };
        try {
            const session = await this._stripe.billingPortal.sessions.create(params);
            let path: string | undefined;
            if (action === PortalAction.ViewInvoices) {
                path = "/invoices";
            } else if (action === PortalAction.ViewPaymentMethods) {
                path = "/wallet";
            } else if (
                subscription?.id &&
                (action === PortalAction.ReactivateSubscription ||
                    action === PortalAction.ManageSubscription ||
                    action === PortalAction.ManageSeats)
            ) {
                path = `/subscriptions/${encodeURIComponent(subscription.id)}`;
            }
            if (path) {
                // These portal paths are undocumented. Keep the portal
                // homepage as the fallback if the session URL format changes.
                const url = new URL(session.url);
                if (url.pathname === "/p/session" && url.searchParams.has("secret")) {
                    if (action === PortalAction.ManageSeats && seatPriceId) {
                        // Keep the subscription's exact price, including its billing interval.
                        path += "/update/confirm";
                        url.searchParams.set("plan", seatPriceId);
                    }
                    url.pathname += path;
                    return url.href;
                }
            }
            return session.url;
        } catch (error) {
            if (
                flowData?.type !== "subscription_update_confirm" ||
                !(error instanceof Stripe.errors.StripeInvalidRequestError)
            ) {
                throw error;
            }

            // Portal configuration can exclude a particular price. Open the plan selector in that case.
            const fallback = {
                ...params,
                flow_data: {
                    type: "subscription_update",
                    subscription_update: { subscription: flowData.subscription_update_confirm.subscription },
                },
            };
            const session = await this._stripe.billingPortal.sessions.create(fallback);
            return session.url;
        }
    }

    private _getPortalFlow(
        action?: PortalAction,
        tier?: Tier,
        subscription?: Stripe.Subscription | null,
        interval?: BillingInterval
    ) {
        switch (action) {
            case PortalAction.UpdateBillingInfo:
                return { type: "customer_update" } as const;
            case PortalAction.AddPaymentMethod:
                return { type: "payment_method_update" } as const;
            case PortalAction.CancelSubscription:
                return subscription
                    ? ({
                          type: "subscription_cancel",
                          subscription_cancel: { subscription: subscription.id },
                      } as const)
                    : undefined;
            case PortalAction.UpdateSubscription: {
                if (!subscription) {
                    return;
                }
                if (tier === Tier.Free) {
                    return {
                        type: "subscription_cancel",
                        subscription_cancel: { subscription: subscription.id },
                    } as const;
                }
                const [item] = subscription.items.data;
                const product = tier && this._getProduct(tier);
                const price =
                    (interval ?? item?.price.recurring?.interval) === "month"
                        ? product && product.priceMonthly
                        : product && product.priceAnnual;
                if (subscription.items.data.length === 1 && item && price && price.id !== item.price.id) {
                    return {
                        type: "subscription_update_confirm",
                        subscription_update_confirm: {
                            subscription: subscription.id,
                            // Stripe requires an explicit single seat when switching from a multi-seat plan to Premium.
                            items: [{ id: item.id, price: price.id, ...(tier === Tier.Premium && { quantity: 1 }) }],
                        },
                    } as const;
                }
                return {
                    type: "subscription_update",
                    subscription_update: { subscription: subscription.id },
                } as const;
            }
        }
    }

    protected async _handlePortalRequest(httpReq: IncomingMessage, httpRes: ServerResponse) {
        const params = new URL(httpReq.url!, "http://localhost").searchParams;

        if (!(await this._verifyPortalParams(params))) {
            httpRes.writeHead(401);
            httpRes.write("Invalid or expired url!");
            httpRes.end();
            return;
        }

        const email = params.get("email");
        const action = (params.get("action") as PortalAction | null) || undefined;
        const tier = (params.get("tier") as Tier | null) || undefined;

        if (!email) {
            httpRes.statusCode = 400;
            httpRes.end();
            return;
        }

        const provisioning = await this.getProvisioning({ email });

        if (!provisioning.account.accountId) {
            httpRes.statusCode = 400;
            httpRes.end();
            return;
        }

        const customer = await this._getCustomer(provisioning.account);

        const interval = params.get("interval");
        const url = await this._getStripeUrl(
            customer,
            action,
            tier,
            interval === "month" || interval === "year" ? interval : undefined
        );

        if (!url) {
            httpRes.statusCode = 400;
            httpRes.end();
            return;
        }

        httpRes.writeHead(302, { Location: url });
        httpRes.end();
    }

    private async _signPortalParams(params: URLSearchParams) {
        params.set("ts", Date.now().toString());

        params.sort();

        const sig = await getCryptoProvider().sign(
            base64ToBytes(this.config.portalSecret),
            stringToBytes(params.toString()),
            new HMACParams()
        );

        params.set("sig", bytesToBase64(sig));
    }

    private async _verifyPortalParams(params: URLSearchParams) {
        const sig = params.get("sig");
        const ts = Number(params.get("ts"));

        if (!sig || isNaN(ts) || Date.now() - ts < 0 || Date.now() - ts > this.config.urlsExpireAfter * 1000) {
            return false;
        }

        params.delete("sig");
        params.sort();

        return getCryptoProvider().verify(
            base64ToBytes(this.config.portalSecret),
            base64ToBytes(sig),
            stringToBytes(params.toString()),
            new HMACParams()
        );
    }

    private async _getPortalUrl(
        prov: AccountProvisioning,
        action?: PortalAction,
        tier?: Tier,
        interval?: BillingInterval
    ) {
        const url = new URL(`${this.config.url}/portal`);

        url.searchParams.set("email", prov.email!);

        if (action) {
            url.searchParams.set("action", action);
        }

        if (tier) {
            url.searchParams.set("tier", tier);
        }

        if (interval) url.searchParams.set("interval", interval);
        await this._signPortalParams(url.searchParams);

        return url.toString();
    }

    private async _renderPlans(
        tiers: Tier[],
        account: AccountProvisioning,
        allowUpdate = true,
        highlightFeature?: string
    ) {
        const requested = highlightFeature?.toLowerCase();
        const matches = (feature: string) => !!requested && feature.toLowerCase().includes(requested);

        const { subscription, price, tier: currentTier } = this._getSubscriptionInfo(await this._getCustomer(account));
        const intervals = (["month", "year"] as const).filter((interval) =>
            tiers.some((tier) => {
                const product = this._getProduct(tier);
                return tier !== Tier.Free && (interval === "year" ? product?.priceAnnual : product?.priceMonthly);
            })
        );
        const selected = price?.recurring?.interval === "year" && intervals.includes("year") ? "year" : intervals[0];
        const tabs =
            intervals.length > 1
                ? html`
                      <div class="billing-tabs" role="radiogroup" aria-label="Billing frequency">
                          ${intervals
                              .map(
                                  (interval) => html`
                                      <label>
                                          <input
                                              type="radio"
                                              name="billing-interval"
                                              value="${interval}"
                                              ${selected === interval ? "checked" : ""}
                                          />
                                          <span>${interval === "month" ? "Monthly" : "Annual"}</span>
                                      </label>
                                  `
                              )
                              .join("")}
                      </div>
                  `
                : "";
        const rows = await Promise.all(
            tiers.map(async (tier) => {
                const product = this._getProduct(tier);
                if (!product) return "";
                const info = this._tiers[tier];
                // Higher tiers summarize inherited features in a single line.
                const highlighted =
                    info.features.find(matches) ?? this._tiers[Tier.Premium].features.find(matches) ?? highlightFeature;
                const features =
                    highlighted && !info.features.includes(highlighted)
                        ? [highlighted, ...info.features]
                        : info.features;
                const current = tier === currentTier;
                const perSeat = tier === Tier.Team || tier === Tier.Business;
                const quantity = tier === Tier.Family ? info.minSeats || 5 : 1;
                const options = await Promise.all(
                    intervals.map(async (interval) => {
                        const annual = interval === "year";
                        const quote = annual ? product.priceAnnual : product.priceMonthly;
                        const samePlan = current && (tier === Tier.Free || price?.recurring?.interval === interval);
                        const action = samePlan
                            ? "Manage Subscription"
                            : tier === Tier.Free
                            ? "Switch to Free"
                            : current
                            ? `Switch to ${annual ? "annual" : "monthly"} billing`
                            : subscription
                            ? `Switch to ${info.name}`
                            : "Try for 30 days";
                        const available = tier === Tier.Free || !!quote;
                        const canChange = allowUpdate && available && !(current && tier === Tier.Free);
                        const cost =
                            tier === Tier.Free
                                ? "Free"
                                : !quote
                                ? "Unavailable"
                                : quote.unit_amount == null
                                ? "See Stripe"
                                : new Intl.NumberFormat("en-US", {
                                      style: "currency",
                                      currency: quote.currency,
                                  }).format((quote.unit_amount * quantity) / 100);
                        return {
                            label: samePlan
                                ? html`<span class="billing-${interval} tiny tag highlighted semibold"
                                      >Current plan</span
                                  >`
                                : "",
                            price: html`<span class="billing-${interval}">
                                <strong class="large">${cost}</strong>
                                ${quote && tier !== Tier.Free
                                    ? html`<span class="small subtle plan-line"
                                          >${perSeat ? "per user<wbr>/" : "per "}${interval}</span
                                      >`
                                    : ""}
                            </span>`,
                            link: canChange
                                ? html`<a
                                      class="plan-action plain semibold click hover billing-${interval}"
                                      href="${samePlan
                                          ? await this._getPortalUrl(account, PortalAction.ManageSubscription)
                                          : await this._getPortalUrl(
                                                account,
                                                PortalAction.UpdateSubscription,
                                                tier,
                                                interval
                                            )}"
                                      >${action}</a
                                  >`
                                : "",
                        };
                    })
                );
                return html`
                    <details class="plan-row" data-tier="${tier}" name="plans">
                        <summary class="horizontal start-aligning spacing layout">
                            <pl-icon class="large highlighted" icon="${info.icon}"></pl-icon>
                            <span class="vertical half-spacing stretch collapse layout">
                                <span class="plan-heading">
                                    <strong class="large">${info.name}</strong>
                                    ${options.map((o) => o.label).join("")}
                                </span>
                                <span class="small subtle">${info.description}</span>
                            </span>
                            <span class="plan-price">${options.map((o) => o.price).join("")}</span>
                            <pl-icon class="small subtle plan-chevron" icon="chevron-down"></pl-icon>
                        </summary>
                        <div class="plan-body">
                            <ul class="plain small vertical spacing layout">
                                ${features
                                    .map(
                                        (feature) => html`
                                            <li
                                                class="horizontal spacing start-aligning layout ${feature ===
                                                highlighted
                                                    ? "highlighted bold"
                                                    : ""}"
                                            >
                                                <pl-icon class="highlighted" icon="check" aria-hidden="true"></pl-icon>
                                                <span class="stretch">${feature}</span>
                                            </li>
                                        `
                                    )
                                    .join("")}
                            </ul>
                            ${options.map((o) => o.link).join("")}
                        </div>
                    </details>
                `;
            })
        );
        return html`<div class="plan-list">
            <style>
                ${legacyPlanStyles}
            </style>
            ${tabs}
            <div class="box">${rows.join("")}</div>
        </div>`;
    }

    private async _renderSubscription(
        account: AccountProvisioning,
        paymentMethods: Stripe.PaymentMethod[],
        latestInvoice: Stripe.Invoice | null
    ) {
        const customer = await this._getCustomer(account);
        const { tierInfo, subscription, item, seatPriceId } = this._getSubscriptionInfo(customer);
        const paymentMethod =
            subscription && paymentMethods.find((pm) => pm.id === subscription.default_payment_method);
        const country = customer.address?.country || paymentMethod?.card?.country || undefined;
        const periodEnd = (subscription && new Date(subscription.current_period_end * 1000))?.toLocaleDateString(
            country
        );
        const status = subscription?.status || "active";
        const paymentError = (latestInvoice?.payment_intent as Stripe.PaymentIntent)?.last_payment_error;

        const invoiceDetails = latestInvoice
            ? html`
                  <div class="padded ${paymentError ? "negative highlighted" : ""}">
                      ${latestInvoice.lines.data
                          .map(
                              (line) => html`
                                  <div class="spacing horizontal layout">
                                      <div class="stretch">${line.description}</div>
                                      <div class="bold">
                                          ${new Intl.NumberFormat(country, {
                                              style: "currency",
                                              currency: line.currency,
                                          }).format(line.amount / 100)}
                                      </div>
                                  </div>
                              `
                          )
                          .join("")}
                      <div class="horizontal center-aligning top-margined layout">
                          <div
                              class="stretch small semibold horizontal center-aligning half-spacing layout invoice-action"
                          >
                              ${latestInvoice.hosted_invoice_url
                                  ? html`<span>View Invoice</span
                                        ><pl-icon icon="arrow-right" aria-hidden="true"></pl-icon>`
                                  : ""}
                          </div>
                          ${latestInvoice.lines.data.length > 1
                              ? html`
                                    <div class="bold">
                                        ${new Intl.NumberFormat(country, {
                                            style: "currency",
                                            currency: latestInvoice.currency,
                                        }).format(latestInvoice.total / 100)}
                                    </div>
                                `
                              : ""}
                      </div>
                      ${paymentError
                          ? html`
                                <div class="top-margined bold">
                                    <pl-icon icon="error" class="inline"></pl-icon>
                                    ${paymentError.message || "There was a problem with your payment method."}
                                </div>
                            `
                          : ""}
                  </div>
              `
            : "";

        const cardLabel = (last4: string) => html`
            using
            <strong class="left-half-margined nowrap"
                ><pl-icon icon="credit" class="inline"></pl-icon> •••• ${last4}</strong
            >
        `;

        return html`
            <div class="vertical layout">
                <div class="padded">
                    <div class="horizontal center-aligning wrapping spacing layout">
                        <div class="stretch large semibold">${tierInfo.name}</div>
                        <div class="horizontal center-aligning spacing layout">
                            ${item?.quantity && item.quantity > 1
                                ? html`
                                      <div
                                          class="small tag uppercase semibold nowrap horizontal center-aligning spacing layout"
                                      >
                                          <pl-icon icon="members" class="inline" aria-hidden="true"></pl-icon>
                                          <span>${item.quantity} seats</span>
                                      </div>
                                  `
                                : ""}
                            <div
                                class="small tag uppercase semibold ${["active", "trialing"].includes(status)
                                    ? "highlighted"
                                    : "warning"}"
                            >
                                ${status}
                            </div>
                        </div>
                    </div>
                    ${subscription
                        ? html`
                              <div
                                  class="small ${paymentError || subscription.cancel_at_period_end
                                      ? "negative highlighted"
                                      : "subtle"} top-half-margined"
                              >
                                  ${paymentError
                                      ? html`<pl-icon icon="error" class="inline"></pl-icon>
                                            Payment failed
                                            ${paymentError.payment_method?.card
                                                ? cardLabel(paymentError.payment_method.card.last4)
                                                : ""} `
                                      : subscription.cancel_at_period_end
                                      ? html` Cancels on ${periodEnd} `
                                      : html`
                                            Renews on ${periodEnd}
                                            ${paymentMethod?.card ? cardLabel(paymentMethod.card.last4) : ""}
                                        `}
                              </div>
                          `
                        : ""}
                </div>
                <div class="vertical layout stretch">
                    <div class="vertically-padded spacing vertical layout">
                        ${subscription?.cancel_at_period_end
                            ? html`
                                  <a href="${await this._getPortalUrl(account, PortalAction.ReactivateSubscription)}">
                                      <button class="click hover primary text-centering fill-horizontally">
                                          Reactivate
                                      </button>
                                  </a>
                              `
                            : html`
                                  ${seatPriceId
                                      ? html`
                                            <a href="${await this._getPortalUrl(account, PortalAction.ManageSeats)}">
                                                <button class="click hover text-centering fill-horizontally">
                                                    Manage Seats
                                                </button>
                                            </a>
                                        `
                                      : ""}
                                  <details class="change-plan" data-dialog>
                                      <summary class="click hover text-centering semibold">
                                          ${subscription ? "Switch Plan" : "Upgrade"}
                                          <pl-icon icon="chevron-down" aria-hidden="true"></pl-icon>
                                      </summary>
                                      ${await this._renderPlans(
                                          [Tier.Free, Tier.Premium, Tier.Family, Tier.Team, Tier.Business],
                                          account
                                      )}
                                  </details>
                                  ${subscription
                                      ? html`
                                            <a
                                                href="${await this._getPortalUrl(
                                                    account,
                                                    PortalAction.CancelSubscription
                                                )}"
                                            >
                                                <button class="click hover negative text-centering fill-horizontally">
                                                    Cancel Subscription
                                                </button>
                                            </a>
                                        `
                                      : ""}
                              `}
                    </div>
                </div>
            </div>
            ${latestInvoice
                ? html`
                      <div class="vertical layout">
                          <div class="padded">
                              <div class="horizontal center-aligning layout">
                                  <div class="stretch large semibold">Latest Invoice</div>
                                  <div
                                      class="small tag uppercase semibold ${paymentError ? "negative" : ""} highlighted"
                                  >
                                      ${paymentError ? "failed payment" : latestInvoice.status}
                                  </div>
                              </div>
                              <div class="small subtle top-half-margined">
                                  ${new Date(latestInvoice.created * 1000).toLocaleDateString(country)}
                              </div>
                          </div>
                          <div class="vertical layout stretch">
                              <div>
                                  ${latestInvoice.hosted_invoice_url
                                      ? html`<a href="${latestInvoice.hosted_invoice_url}" class="invoice-link plain"
                                            >${invoiceDetails}</a
                                        >`
                                      : invoiceDetails}
                                  <div class="vertically-padded spacing vertical layout">
                                      <a href="${await this._getPortalUrl(account, PortalAction.ViewInvoices)}">
                                          <button class="click hover text-centering fill-horizontally">
                                              All Invoices
                                          </button>
                                      </a>
                                  </div>
                              </div>
                          </div>
                      </div>
                  `
                : ""}
        `;
    }

    private async _renderCustomerInfo(
        account: AccountProvisioning,
        paymentMethods: Stripe.PaymentMethod[],
        latestInvoice: Stripe.Invoice | null
    ) {
        const customer = await this._getCustomer(account);
        const paymentIntent = latestInvoice?.payment_intent as Stripe.PaymentIntent;
        const paymentError = paymentIntent?.last_payment_error;
        return html`
            <div class="vertical layout">
                <div class="vertical layout stretch">
                    <div class="vertical layout">
                        <div class="padded">
                            <div class="tiny input-label">Email</div>
                            <div>${customer.email}</div>
                        </div>
                        <div class="padded">
                            <div class="tiny input-label">Address</div>
                            ${customer.name ? html`<div>${customer.name}</div>` : ""}
                            ${customer.address?.line1 ? html`<div>${customer.address?.line1}</div>` : ""}
                            ${customer.address?.line2 ? html`<div>${customer.address?.line2}</div>` : ""}
                            ${customer.address?.city
                                ? html`<div>${customer.address?.postal_code} ${customer.address?.city}</div>`
                                : ""}
                        </div>
                        ${customer.tax_ids?.data[0]
                            ? html`
                                  <div class="padded">
                                      <div class="tiny input-label">Tax ID</div>
                                      <div>${customer.tax_ids.data[0].value}</div>
                                  </div>
                              `
                            : ""}
                        <div class="vertically-padded">
                            <a href="${await this._getPortalUrl(account, PortalAction.UpdateBillingInfo)}">
                                <button class="click hover text-centering fill-horizontally">Update</button>
                            </a>
                        </div>
                    </div>
                </div>
            </div>

            <div class="vertical layout">
                <h2 class="padded uppercase semibold section-title">Payment Methods</h2>
                <div class="vertical layout stretch">
                    <div class="vertical layout">
                        ${paymentMethods
                            .map(({ id, card }) => {
                                return html`
                                    ${card
                                        ? html`
                                              <div class="padded">
                                                  <div class="center-aligning spacing horizontal layout">
                                                      <pl-icon icon="credit"></pl-icon>
                                                      <div class="stretch">
                                                          ${cardBrands.get(card.brand) || ""}
                                                          <span class="nowrap">•••• ${card.last4}</span>
                                                      </div>
                                                      <div class="small subtle nowrap">
                                                          Expires ${card.exp_month} / ${card.exp_year}
                                                      </div>
                                                  </div>
                                                  ${paymentError && paymentError.payment_method?.id === id
                                                      ? html`<div class="small negative highlighted top-margined">
                                                            <pl-icon icon="error" class="inline"></pl-icon>
                                                            ${paymentError.message ||
                                                            "There was a problem with your payment method."}
                                                        </div>`
                                                      : ""}
                                              </div>
                                          `
                                        : ""}
                                `;
                            })
                            .join("")}
                        <div class="vertically-padded stretch">
                            ${paymentMethods.length
                                ? html`
                                      <a href="${await this._getPortalUrl(account, PortalAction.ViewPaymentMethods)}">
                                          <button class="click hover text-centering fill-horizontally">Update</button>
                                      </a>
                                  `
                                : html`
                                      <a href="${await this._getPortalUrl(account, PortalAction.AddPaymentMethod)}">
                                          <button class="click hover text-centering fill-horizontally">
                                              Add Payment Method
                                          </button>
                                      </a>
                                  `}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    private async _renderBillingPage(
        account: AccountProvisioning,
        paymentMethods: Stripe.PaymentMethod[],
        latestInvoice: Stripe.Invoice | null
    ): Promise<RichContent> {
        return {
            styles: stripeStyles,
            type: "html",
            content: html`
                <div>
                    <h2 class="padded uppercase semibold section-title">Subscription</h2>

                    <div class="vertical spacing layout">
                        ${await this._renderSubscription(account, paymentMethods, latestInvoice)}
                    </div>
                </div>

                <div>
                    <h2 class="padded uppercase semibold section-title">Billing Info</h2>

                    <div class="vertical spacing layout">
                        ${await this._renderCustomerInfo(account, paymentMethods, latestInvoice)}
                    </div>
                </div>
            `,
        };
    }

    private async _handleStripeEvent(httpReq: IncomingMessage, httpRes: ServerResponse) {
        httpRes.on("error", (e) => {
            console.error(e);
        });

        let event: Stripe.Event;

        try {
            const body = await readBody(httpReq);
            if (this.config.webhookSecret) {
                event = this._stripe.webhooks.constructEvent(
                    body,
                    httpReq.headers["stripe-signature"] as string,
                    this.config.webhookSecret
                );
            } else {
                event = JSON.parse(body);
            }
        } catch (e) {
            httpRes.statusCode = 400;
            httpRes.end();
            return;
        }

        let customer: Stripe.Customer | Stripe.DeletedCustomer | undefined = undefined;

        switch (event.type) {
            case "customer.updated":
                customer = event.data.object as Stripe.Customer;
                break;
            case "customer.subscription.deleted":
            case "customer.subscription.created":
            case "customer.subscription.updated":
                const sub = event.data.object as Stripe.Subscription;
                customer = await this._stripe.customers.retrieve(sub.customer as string);
                break;
        }
        if (customer && !customer.deleted && customer.email) {
            const provisioning = await this.getProvisioning({
                email: customer.email,
                accountId: customer.metadata.account,
            });
            await this._syncBilling(provisioning);
        }

        httpRes.statusCode = 200;
        httpRes.end();
    }

    protected async _handleSyncBilling(httpReq: IncomingMessage, httpRes: ServerResponse) {
        let params: { email: string; accountId?: string };
        try {
            const body = await readBody(httpReq);
            params = JSON.parse(body);
        } catch (e) {
            httpRes.statusCode = 400;
            httpRes.end();
            return;
        }

        const provisioning = await this.getProvisioning({
            email: params.email,
            accountId: params.accountId,
        });

        await this._syncBilling(provisioning);

        httpRes.statusCode = 200;
        httpRes.end();
    }

    protected async _handleCallbackRequest(_httpReq: IncomingMessage, httpRes: ServerResponse) {
        // const params = new URL(httpReq.url!, "http://localhost").searchParams;
        // const message = params.get("message");

        httpRes.write(
            html`
                <!DOCTYPE html>
                <html>
                    <head>
                        <script>
                            window.close();
                        </script>
                    </head>
                    <body></body>
                </html>
            `
        );
        httpRes.end();
    }

    protected async _handleRequest(httpReq: IncomingMessage, httpRes: ServerResponse) {
        const path = new URL(httpReq.url!, "http://localhost").pathname;

        if (path.endsWith("/stripe_webhooks")) {
            if (httpReq.method !== "POST") {
                httpRes.statusCode = 405;
                httpRes.end();
                return;
            }

            return this._handleStripeEvent(httpReq, httpRes);
        }

        if (path.endsWith("/sync")) {
            if (httpReq.method !== "POST") {
                httpRes.statusCode = 405;
                httpRes.end();
                return;
            }

            return this._handleSyncBilling(httpReq, httpRes);
        }

        if (path.endsWith("/portal")) {
            if (httpReq.method !== "GET") {
                httpRes.statusCode = 405;
                httpRes.end();
                return;
            }

            return this._handlePortalRequest(httpReq, httpRes);
        }

        if (path.endsWith("/callback")) {
            if (httpReq.method !== "GET") {
                httpRes.statusCode = 405;
                httpRes.end();
                return;
            }

            return this._handleCallbackRequest(httpReq, httpRes);
        }

        httpRes.statusCode = 400;
        httpRes.end();
    }

    private async _startServer() {
        const server = createServer((req, res) => this._handleRequest(req, res));
        server.listen(this.config.port);
    }
}
