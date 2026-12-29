import { AuthServer, AuthType } from "@padloc/core/src/auth";
import { ChangeLogger, Logger, RequestLogger } from "@padloc/core/src/logging";
import { Provisioner, ServerCapability } from "@padloc/core/src/provisioning";
import { Server, ServerHooks } from "@padloc/core/src/server";
import { Storage } from "@padloc/core/src/storage";
import { EnterpriseLoggingBackend, PadlocConfig } from "./config";

export interface ServerServices {
    capabilities?: readonly ServerCapability[];
    authServers?: AuthServer[];
    provisioner?: Provisioner;
    createController?: ServerHooks["createController"];
    changeLogger?: ChangeLogger;
    requestLogger?: RequestLogger;
    onServerCreated?(server: Server): void | Promise<void>;
}

export interface ExtensionContext {
    dryRun: boolean;
}

export interface ServerExtension {
    createLogger?(backend: EnterpriseLoggingBackend): Logger;
    initialize(storage: Storage, context: ExtensionContext): Promise<ServerServices>;
}

export function validateCommunityConfig(config: PadlocConfig, env: NodeJS.ProcessEnv = process.env) {
    const enterpriseSetting = Object.keys(env).find(
        (key) =>
            /^(PL_DIRECTORY_|PL_SERVER_SCIM_SERVER_URL$|PL_AUTH_OAUTH_|PL_LOGGING_BETTER_STACK_)/.test(key) ||
            (key.startsWith("PL_PROVISIONING_") &&
                key !== "PL_PROVISIONING_BACKEND" &&
                !key.startsWith("PL_PROVISIONING_BASIC_")) ||
            (/^PL_(CHANGE|REQUEST)_LOG_/.test(key) &&
                !(key.endsWith("_ENABLED") && env[key]?.toLowerCase() === "false"))
    );
    const enterpriseBackend = [config.logging.backend, config.logging.secondaryBackend].find(
        (backend) => backend === "betterstack"
    );
    if (
        enterpriseSetting ||
        enterpriseBackend ||
        config.auth.types.includes(AuthType.Oauth) ||
        config.provisioning.backend !== "basic"
    ) {
        throw new Error(
            `${
                enterpriseSetting || enterpriseBackend || "The selected authentication/provisioning backend"
            } requires the enterprise server. ` + "Use npm run server:start:enterprise."
        );
    }
}
