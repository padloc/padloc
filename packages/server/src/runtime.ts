import { BatchStorage } from "./storage/transaction";
import { assertDirectorySyncDisabled, deleteDirectoryData } from "./directory";
import { migrateSpaces } from "./space-migration";
import { ServerExtension, validateCommunityConfig } from "./extensions";
import { Server } from "@padloc/core/src/server";
import { setPlatform } from "@padloc/core/src/platform";
import { Logger, MultiLogger, VoidLogger } from "@padloc/core/src/logging";
import { Storage } from "@padloc/core/src/storage";
import { NodePlatform } from "./platform/node";
import { HTTPReceiver } from "./transport/http";
import { GeoIP } from "@padloc/core/src/geoip";
import { DbIpGeoIP, DbIpGeoIPConfig } from "./geoip/dbip";
import { MaxMindGeoIP, MaxMindGeoIPConfig } from "./geoip/maxmind";
import { LevelDBStorage, LevelDBStorageConfig } from "./storage/leveldb";
import { S3AttachmentStorage } from "./attachments/s3";
import { NodeLegacyServer } from "./legacy";
import { AuthServer, AuthType } from "@padloc/core/src/auth";
import { WebAuthnConfig, WebAuthnServer } from "./auth/webauthn";
import { SMTPSender } from "./email/smtp";
import { MongoDBStorage } from "./storage/mongodb";
import { ConsoleMessenger, Messenger, PlainMessage } from "@padloc/core/src/messenger";
import { FSAttachmentStorage, FSAttachmentStorageConfig } from "./attachments/fs";
import {
    AttachmentStorageConfig,
    DataStorageConfig,
    EmailConfig,
    EnterpriseLoggingBackend,
    getConfig,
    GeoIPConfig,
    LoggingConfig,
    PadlocConfig,
} from "./config";
import { MemoryStorage, VoidStorage } from "@padloc/core/src/storage";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { BasicProvisioner, BasicProvisionerConfig } from "@padloc/core/src/provisioning";
import { TotpAuthConfig, TotpAuthServer } from "@padloc/core/src/auth/totp";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { PublicKeyAuthServer } from "@padloc/core/src/auth/public-key";
import { resolve, join } from "path";
import { MongoDBLogger } from "./logging/mongodb";
import { PostgresStorage } from "./storage/postgres";
import { stripPropertiesRecursive, removeTrailingSlash } from "@padloc/core/src/util";
import { PostgresLogger } from "./logging/postgres";
import { LevelDBLogger } from "./logging/leveldb";
import { StdLogger } from "./logging/std";
import { ErrorCode } from "@padloc/core/src/error";

const rootDir = resolve(__dirname, "../../..");
const assetsDir = resolve(rootDir, process.env.PL_ASSETS_DIR || "assets");
const { name } = require(join(assetsDir, "manifest.json"));

if (!process.env.PL_APP_NAME) {
    process.env.PL_APP_NAME = name;
}

export async function initDataStorage(config: DataStorageConfig) {
    switch (config.backend) {
        case "leveldb":
            if (!config.leveldb) {
                config.leveldb = new LevelDBStorageConfig();
            }
            return new LevelDBStorage(config.leveldb);
        case "mongodb":
            if (!config.mongodb) {
                throw "PL_DATA_STORAGE_BACKEND was set to 'mongodb', but no related configuration was found!";
            }
            const storage = new MongoDBStorage(config.mongodb);
            await storage.init();
            return storage;
        case "postgres":
            if (!config.postgres) {
                throw "PL_DATA_STORAGE_BACKEND was set to 'postgres', but no related configuration was found!";
            }
            return new PostgresStorage(config.postgres);
        case "memory":
            return new MemoryStorage();
        case "void":
            return new VoidStorage();
        default:
            throw `Invalid value for PL_DATA_STORAGE_BACKEND: ${config.backend}! Supported values: leveldb, mongodb`;
    }
}

async function initLogger(
    { backend, secondaryBackend, mongodb, postgres, leveldb }: LoggingConfig,
    extension?: ServerExtension
) {
    const createEnterpriseLogger = (backend: EnterpriseLoggingBackend) => {
        if (!extension?.createLogger) {
            throw new Error(`The ${backend} logging backend requires the enterprise server.`);
        }
        return extension.createLogger(backend);
    };
    let primaryLogger: Logger;

    switch (backend) {
        case "mongodb":
            if (!mongodb) {
                throw "PL_LOGGING_BACKEND was set to 'mongodb', but no related configuration was found!";
            }
            const mongoStorage = new MongoDBStorage(mongodb);
            await mongoStorage.init();
            primaryLogger = new MongoDBLogger(mongoStorage);
            break;
        case "postgres":
            if (!postgres) {
                throw "PL_LOGGING_BACKEND was set to 'postgres', but no related configuration was found!";
            }
            primaryLogger = new PostgresLogger(new PostgresStorage(postgres));
            break;
        case "leveldb":
            if (!leveldb) {
                throw "PL_LOGGING_BACKEND was set to 'leveldb', but no related configuration was found!";
            }
            primaryLogger = new LevelDBLogger(new LevelDBStorage(leveldb));
            break;
        case "void":
            // Preserve local diagnostics even when event history is disabled.
            primaryLogger = secondaryBackend === "std" ? new VoidLogger() : new StdLogger(true);
            break;
        case "std":
            primaryLogger = new StdLogger();
            break;
        case "betterstack":
            primaryLogger = createEnterpriseLogger(backend);
            break;
        default:
            throw `Invalid value for PL_LOGGING_BACKEND: ${backend}! Supported values: void, std, mongodb, postgres, leveldb`;
    }

    if (secondaryBackend) {
        let secondaryLogger: Logger;
        switch (secondaryBackend) {
            case "mongodb":
                if (!mongodb) {
                    throw "PL_LOGGING_SECONDARY_BACKEND was set to 'mongodb', but no related configuration was found!";
                }
                const storage = new MongoDBStorage(mongodb);
                await storage.init();
                secondaryLogger = new MongoDBLogger(storage);
                break;
            case "std":
                secondaryLogger = new StdLogger();
                break;
            case "betterstack":
                secondaryLogger = createEnterpriseLogger(secondaryBackend);
                break;
            default:
                throw `Invalid value for PL_LOGGING_SECONDARY_BACKEND: ${secondaryBackend}! Supported values: std, mongodb, betterstack`;
        }
        return new MultiLogger(primaryLogger, secondaryLogger);
    } else {
        return primaryLogger;
    }
}

async function initGeoIP(config: GeoIPConfig, dryRun: boolean): Promise<GeoIP | undefined> {
    if (!config.enabled) {
        return undefined;
    }
    const attribution = config.attributionText.trim()
        ? { text: config.attributionText.trim(), url: config.attributionUrl }
        : undefined;
    switch (config.backend) {
        case "maxmind":
            config.maxmind ??= new MaxMindGeoIPConfig();
            return dryRun
                ? new MaxMindGeoIP(config.maxmind, attribution)
                : new MaxMindGeoIP(config.maxmind, attribution).start();
        case "dbip":
            config.dbip ??= new DbIpGeoIPConfig();
            return dryRun ? new DbIpGeoIP(config.dbip, attribution) : new DbIpGeoIP(config.dbip, attribution).start();
        default:
            throw new Error(`Invalid GeoIP backend: ${config.backend}`);
    }
}

async function initEmailSender({ backend, smtp }: EmailConfig) {
    switch (backend) {
        case "smtp":
            if (!smtp) {
                throw "PL_EMAIL_BACKEND was set to 'smtp', but no related configuration was found!";
            }
            if (!smtp.templateDir) {
                smtp.templateDir = join(assetsDir, "email");
            }
            return new SMTPSender(smtp);
        case "console":
            return new ConsoleMessenger();
        default:
            throw `Invalid value for PL_EMAIL_BACKEND: ${backend}! Supported values: smtp, console`;
    }
}

async function initAttachmentStorage(config: AttachmentStorageConfig) {
    switch (config.backend) {
        case "memory":
            return new MemoryAttachmentStorage();
        case "s3":
            if (!config.s3) {
                throw "PL_ATTACHMENTS_BACKEND was set to 's3', but no related configuration was found!";
            }
            return new S3AttachmentStorage(config.s3);
        case "fs":
            if (!config.fs) {
                config.fs = new FSAttachmentStorageConfig();
            }
            return new FSAttachmentStorage(config.fs);
        default:
            throw `Invalid value for PL_ATTACHMENTS_BACKEND: ${config.backend}! Supported values: fs, s3, memory`;
    }
}

async function initAuthServers(config: PadlocConfig, authEmailSender: Messenger, additional: AuthServer[] = []) {
    const servers: AuthServer[] = [];
    for (const type of config.auth.types) {
        switch (type) {
            case AuthType.Email:
                servers.push(new EmailAuthServer(authEmailSender));
                break;
            case AuthType.Totp:
                if (!config.auth.totp) {
                    config.auth.totp = new TotpAuthConfig();
                }
                servers.push(new TotpAuthServer(config.auth.totp));
                break;
            case AuthType.WebAuthnPlatform:
            case AuthType.WebAuthnPortable:
                if (servers.some((s) => s.supportsType(type))) {
                    continue;
                }
                if (!config.auth.webauthn) {
                    const clientHostName = new URL(config.server.clientUrl).hostname;
                    config.auth.webauthn = new WebAuthnConfig({
                        rpID: clientHostName,
                        rpName: clientHostName,
                        origin: removeTrailingSlash(config.server.clientUrl),
                    });
                }
                const webauthServer = new WebAuthnServer(config.auth.webauthn);
                await webauthServer.init();
                servers.push(webauthServer);
                break;
            case AuthType.PublicKey:
                servers.push(new PublicKeyAuthServer());
                break;
            default:
                const additionalServer = additional.find((server) => server.supportsType(type));
                if (additionalServer) {
                    servers.push(additionalServer);
                    break;
                }
                throw `Invalid authentication type: "${type}" - supported values: ${Object.values(AuthType)}`;
        }
    }
    return servers;
}

async function initProvisioner(config: PadlocConfig, storage: Storage) {
    switch (config.provisioning.backend) {
        case "basic":
            if (!config.provisioning.basic) {
                config.provisioning.basic = new BasicProvisionerConfig();
            }
            return new BasicProvisioner(storage, config.provisioning.basic);
        default:
            throw `Invalid value for PL_PROVISIONING_BACKEND: ${config.provisioning.backend}! Only "basic" provisioning is available in the community server. Use the enterprise server entry point for other provisioning backends.`;
    }
}

export async function init(
    config: PadlocConfig,
    extension?: ServerExtension,
    { dryRun = process.argv.includes("--dryrun") } = {}
) {
    if (!extension) {
        validateCommunityConfig(config);
    }
    setPlatform(new NodePlatform());

    const emailSender = await initEmailSender(config.email);
    const backend = await initDataStorage(config.data);
    if (backend instanceof MongoDBStorage) await backend.requireTransactions();
    const storage: Storage =
        backend instanceof LevelDBStorage || backend instanceof MemoryStorage ? new BatchStorage(backend) : backend;
    if (!extension) {
        try {
            await assertDirectorySyncDisabled(storage);
        } catch (error) {
            if ("close" in backend) await backend.close();
            throw error;
        }
    }
    const logger = await initLogger(config.logging, extension);
    const attachmentStorage = await initAttachmentStorage(config.attachments);
    const services = extension ? await extension.initialize(storage, { dryRun }) : {};
    let authEmailSender = emailSender;
    if (config.auth.types.includes(AuthType.Email)) {
        config.auth.email ??= config.email;
        if (config.auth.email !== config.email) {
            authEmailSender = await initEmailSender(config.auth.email);
        }
    }
    const authServers = await initAuthServers(config, authEmailSender, services.authServers);
    const provisioner = services.provisioner || (await initProvisioner(config, storage));

    let legacyServer: NodeLegacyServer | undefined = undefined;

    if (process.env.PL_LEGACY_URL && process.env.PL_LEGACY_KEY) {
        legacyServer = new NodeLegacyServer({
            url: process.env.PL_LEGACY_URL,
            key: process.env.PL_LEGACY_KEY,
        });
    }

    const geoip = await initGeoIP(config.geoip, dryRun);

    const server = new Server(
        config.server,
        storage,
        emailSender,
        logger,
        authServers,
        attachmentStorage,
        provisioner,
        geoip,
        services.changeLogger,
        services.requestLogger,
        { createController: services.createController, deleteOrgData: (id) => deleteDirectoryData(storage, id) },
        legacyServer,
        services.capabilities
    );

    if (!dryRun) {
        await migrateSpaces(storage);
    }
    await services.onServerCreated?.(server);

    // Skip starting listener if --dryrun flag is present
    if (dryRun) {
        return server;
    }

    const dependencies = [backend, attachmentStorage, ...new Set([emailSender, authEmailSender])];
    const healthChecks = dependencies.flatMap((dependency) =>
        "checkHealth" in dependency ? [() => dependency.checkHealth()] : []
    );
    console.log(`Starting server on port ${config.transport.http.port}`);
    new HTTPReceiver(config.transport.http, healthChecks).listen((req) => server.handle(req));

    // Notify admin if any uncaught exceptions cause the program to restart
    let exiting = false;
    process.on("uncaughtException", async (error: unknown) => {
        if (exiting) {
            return;
        }
        exiting = true;
        const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : "Unknown exception");
        const exitTimeout = setTimeout(() => process.exit(1), 5000);
        await Promise.allSettled([
            (async () => {
                logger.log("error", {
                    kind: "uncaught_exception",
                    error: { code: ErrorCode.SERVER_ERROR, message: err.message, stack: err.stack },
                });
                await logger.flush?.();
            })(),
            (async () => {
                if (!config.server.reportErrors) {
                    return;
                }
                await emailSender.send(
                    config.server.reportErrors,
                    new PlainMessage({
                        message: `An uncaught exception occured at ${new Date().toISOString()}:\n${err.message}\n${
                            err.stack
                        }`,
                    })
                );
            })(),
        ]);
        clearTimeout(exitTimeout);
        process.exit(1);
    });
    return server;
}

export async function start(config: PadlocConfig = getConfig(), extension?: ServerExtension) {
    try {
        await init(config, extension);
        if (process.argv.includes("--dryrun")) {
            return;
        }
        console.log(
            "Server started with config: ",
            JSON.stringify(stripPropertiesRecursive(config.toRaw(), ["kind", "version"]), null, 4)
        );
    } catch (e) {
        process.exitCode = 1;
        console.error(
            "Init failed. Error: ",
            e,
            "\nConfig: ",
            JSON.stringify(stripPropertiesRecursive(config.toRaw(), ["kind", "version"]), null, 4)
        );
    }
}
