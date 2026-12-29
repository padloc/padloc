import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { after, afterEach, before, beforeEach } from "mocha";
import { getPlatform, setPlatform } from "@padloc/core/src/platform";
import { Server } from "@padloc/core/src/server";
import { Storage } from "@padloc/core/src/storage";
import { init } from "@padloc/server/src/runtime";
import { BatchStorage } from "@padloc/server/src/storage/transaction";
import { EnterpriseConfig } from "../../src/config";
import { EnterpriseExtension } from "../../src/services";

type Backend = "memory" | "leveldb" | "postgres" | "mongodb";
const backends: Backend[] = ["memory", "leveldb", "postgres", "mongodb"];

export function selectedBackends(): Backend[] {
    const target = process.env.PL_TEST_STORAGE;
    if (!target) return ["memory", "leveldb"];
    if (target === "all") return backends;
    const backend = backends.find((name) => name === target);
    if (!backend) throw new Error(`Unknown storage test target: ${target}`);
    return [backend];
}

// Stop at a specific persistence boundary without bypassing the backend transaction.
export async function withFailedSave(storage: Storage, kind: string, run: () => Promise<unknown>) {
    const save = storage.save;
    try {
        storage.save = async (obj) => {
            if (obj.kind === kind) throw new Error("interrupted " + kind);
            await save.call(storage, obj);
        };
        await run();
    } finally {
        storage.save = save;
    }
}

async function freePort() {
    const socket = createServer();
    await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.listen(0, "127.0.0.1", resolve);
    });
    const { port } = socket.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => socket.close((error) => (error ? reject(error) : resolve())));
    return String(port);
}

// One container per backend, one empty database per test. Never read deployment credentials.
export function storageFixture(backend: Backend) {
    const project = "padloc-test-" + randomUUID();
    const file = resolve(__dirname, "../../../../../docker-compose.test.yml");
    let port: string;
    let dir: string;
    let config: EnterpriseConfig;
    let server: Server | undefined;
    const platform = getPlatform();

    async function compose(...args: string[]) {
        await promisify(execFile)("docker", ["compose", "-p", project, "-f", file, ...args], {
            env: { ...process.env, TEST_DB_PORT: port },
        });
    }

    if (backend === "postgres" || backend === "mongodb") {
        before(async function () {
            this.timeout(300000);
            port = await freePort();
            await compose("up", "--wait", "--wait-timeout", "90", backend);
        });
        after(async function () {
            this.timeout(60000);
            if (port) await compose("down", "--volumes", "--timeout", "5");
        });
    }

    async function open(edition: "community" | "enterprise" = "enterprise") {
        server = await init(config, edition === "enterprise" ? new EnterpriseExtension(config) : undefined, {
            dryRun: true,
        });
        return server;
    }

    async function close() {
        if (!server) return;
        const storage = server.storage instanceof BatchStorage ? server.storage["backend"] : server.storage;
        server = undefined;
        if ("close" in storage && typeof storage.close === "function") await storage.close();
    }

    beforeEach(async () => {
        const database = "test_" + randomUUID().replace(/-/g, "");
        if (backend === "postgres") await compose("exec", "-T", "postgres", "createdb", "-U", "padloc", database);
        if (backend === "leveldb") dir = await mkdtemp(resolve(tmpdir(), "padloc-storage-"));
        config = new EnterpriseConfig().fromEnv({
            PL_DATA_BACKEND: backend,
            PL_ATTACHMENTS_BACKEND: "memory",
            PL_DATA_LEVELDB_DIR: dir,
            PL_DATA_POSTGRES_HOST: "127.0.0.1",
            PL_DATA_POSTGRES_PORT: port,
            PL_DATA_POSTGRES_DATABASE: database,
            PL_DATA_POSTGRES_USER: "padloc",
            PL_DATA_POSTGRES_PASSWORD: "padloc-test",
            PL_DATA_MONGODB_HOST: "localhost",
            PL_DATA_MONGODB_PORT: port,
            PL_DATA_MONGODB_DATABASE: database,
        });
        await open();
    });

    afterEach(async () => {
        setPlatform(platform);
        await close();
        if (dir) await rm(dir, { recursive: true, force: true });
    });

    return {
        get server() {
            return server!;
        },
        async reopen(edition: "community" | "enterprise" = "enterprise") {
            // Memory has no database to reopen. Keep its storage and use the
            // Community controller directly when exercising the edition switch.
            if (backend === "memory") return server!;
            await close();
            return open(edition);
        },
    };
}
