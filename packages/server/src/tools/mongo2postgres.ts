import { readFileSync } from "fs";
import { resolve } from "path";
import { Pool } from "pg";
import { getConfig } from "../config";
import { createMongoClient } from "../storage/mongodb";
import { PostgresConfig } from "../storage/postgres";

function getPostgresPool(config: PostgresConfig) {
    const { host, user, password, port, database, tls, tlsCAFile } = config;
    const tlsCAFilePath = tlsCAFile && resolve(process.cwd(), tlsCAFile);
    const ca = tlsCAFilePath && readFileSync(tlsCAFilePath).toString();
    return new Pool({
        host,
        user,
        password,
        port,
        database,
        ssl: tls
            ? {
                  rejectUnauthorized: false,
                  ca,
              }
            : undefined,
    });
}

async function main() {
    const config = getConfig();
    console.log("Migrating data from MongoDB to PostgreSQL");
    const mongoConfig = config.data.mongodb!;
    const mongoClient = createMongoClient(mongoConfig, mongoConfig.authDatabase || mongoConfig.database);
    await mongoClient.connect();
    const mongo = mongoClient.db("padloc_data");
    const postgres = getPostgresPool(config.data.postgres!);

    for (const collName of ["account", "auth", "keystoreentry", "org", "provisioningentry", "session", "vault"]) {
        await postgres.query(
            `
                CREATE TABLE IF NOT EXISTS ${collName} (
                    id text PRIMARY KEY,
                    data jsonb NOT NULL
                )
            `
        );

        const entries = await mongo.collection(collName).find();
        let i = 0;
        const count = await entries.count();
        for await (const obj of entries) {
            i++;
            console.log(`copying ${collName} ${i}/${count}`);
            const { _id, ...data } = obj;
            await postgres.query(
                `
                INSERT INTO ${collName} (id, data) values($1, $2) ON CONFLICT (id) DO
                    UPDATE SET data=$2
            `,
                [obj.id, data]
            );
        }
    }
}

main();
