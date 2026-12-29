import { AuthType } from "@padloc/core/src/auth";
import { EnterpriseController } from "./controller";
import { DirectoryStore } from "./directory-store";
import { ScimDirectoryService } from "./directory-service";
import { uuid } from "@padloc/core/src/util";
import { BasicProvisioner } from "@padloc/core/src/provisioning";
import { Storage } from "@padloc/core/src/storage";
import { ExtensionContext, ServerExtension, ServerServices } from "@padloc/server/src/extensions";
import { EnterpriseLoggingBackend } from "@padloc/server/src/config";
import { initDataStorage } from "@padloc/server/src/runtime";
import { EnterpriseConfig } from "./config";
import { OauthServer } from "./auth/oauth";
import { DirectorySync } from "./directory";
import { finishDirectoryMigration } from "./directory-migration";
import { ScimServer } from "./scim";
import { DirectoryProvisioner } from "./provisioning/directory";
import { OauthProvisioner, OauthProvisionerConfig } from "./provisioning/oauth";
import { ChangeLogger, RequestLogger } from "./logging";
import { ApiProvisioner } from "./provisioning/api";
import { StripeProvisioner } from "./provisioning/stripe";
import { BetterStackLogger } from "./logging/better-stack";

export class EnterpriseExtension implements ServerExtension {
    constructor(private readonly config: EnterpriseConfig) {}

    createLogger(_backend: EnterpriseLoggingBackend) {
        const { betterStack } = this.config.logging;
        if (!betterStack) {
            throw new Error(
                "The betterstack logger requires PL_LOGGING_BETTER_STACK_HOST and PL_LOGGING_BETTER_STACK_TOKEN."
            );
        }
        return new BetterStackLogger(betterStack);
    }

    async initialize(storage: Storage, { dryRun }: ExtensionContext): Promise<ServerServices> {
        const { config } = this;
        // Validate before starting listeners or creating subscriptions.
        if (config.provisioning.backend === "api" && !config.provisioning.api?.apiKey) {
            throw new Error("API provisioning requires PL_PROVISIONING_API_API_KEY.");
        }
        if (config.provisioning.backend === "stripe" && !config.provisioning.stripe?.secretKey) {
            throw new Error("Stripe provisioning requires PL_PROVISIONING_STRIPE_SECRET_KEY.");
        }
        if (
            (config.auth.types.includes(AuthType.Oauth) || config.provisioning.backend === "oauth") &&
            !config.auth.oauth
        ) {
            throw new Error("OAuth requires PL_AUTH_OAUTH_* configuration.");
        }
        if (config.directory.providers.length > 1) throw new Error("Only one directory provider is supported.");
        for (const provider of config.directory.providers) {
            if (provider !== "scim") {
                throw new Error(`Unsupported directory provider: ${provider}`);
            }
        }

        // Preserve the existing explicit PL_SERVER_SCIM_SERVER_URL override.
        if (!process.env.PL_SERVER_SCIM_SERVER_URL) {
            config.server.scimServerUrl = config.directory.scim.url;
        }
        const providers = config.directory.providers.map(() => new ScimServer(config.directory.scim, storage));
        // Owners must be able to disconnect even after the provider has been removed.
        const directory = providers.length
            ? new ScimDirectoryService(storage, config.server.scimServerUrl)
            : new DirectoryStore(storage);
        const services: ServerServices = {
            capabilities: directory.update ? ["directorySync"] : [],
            authServers: config.auth.types.includes(AuthType.Oauth) ? [new OauthServer(config.auth.oauth!)] : [],
            createController: (server, context) => new EnterpriseController(server, context, directory),
        };

        let startProvisioner: (() => Promise<void>) | undefined;
        let provisioner: BasicProvisioner;
        switch (config.provisioning.backend) {
            case "basic":
                provisioner = new BasicProvisioner(storage, config.provisioning.basic);
                break;
            case "api": {
                const apiProvisioner = new ApiProvisioner(config.provisioning.api!, storage);
                provisioner = apiProvisioner;
                startProvisioner = () => apiProvisioner.init();
                break;
            }
            case "stripe": {
                const stripeProvisioner = new StripeProvisioner(config.provisioning.stripe!, storage);
                provisioner = stripeProvisioner;
                startProvisioner = () => stripeProvisioner.init();
                break;
            }
            case "directory":
                provisioner = new DirectoryProvisioner(storage, providers, config.provisioning.directory);
                break;
            case "oauth":
                provisioner = new OauthProvisioner(
                    storage,
                    config.provisioning.oauth || new OauthProvisionerConfig(),
                    config.auth.oauth!
                );
                break;
            default:
                throw new Error(`Unsupported provisioning backend: ${config.provisioning.backend}`);
        }
        services.provisioner = provisioner;

        // Disabling capture must not remove access to previously recorded audit entries.
        services.changeLogger = new ChangeLogger(
            config.changeLog.storage ? await initDataStorage(config.changeLog.storage) : storage,
            config.changeLog
        );
        services.requestLogger = new RequestLogger(
            config.requestLog.storage ? await initDataStorage(config.requestLog.storage) : storage,
            config.requestLog
        );
        const syncId = await uuid();
        services.onServerCreated = async (server) => {
            new DirectorySync(
                server.makeController({ id: syncId }),
                providers,
                provisioner instanceof DirectoryProvisioner ? provisioner : undefined
            );
            if (!dryRun) {
                // Honor existing suspensions even when starting only to disconnect.
                await finishDirectoryMigration(storage);
                await startProvisioner?.();
                for (const provider of providers) {
                    await provider.init();
                }
            }
        };
        return services;
    }
}
