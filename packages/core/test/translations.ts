import { strict as assert } from "assert";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import { suite, test } from "mocha";
import { getDefaultLanguage, loadLanguage, setDefaultLanguage, translate } from "@padloc/locale/src/translate";
import { MemoryAttachmentStorage } from "../src/attachment";
import { Client } from "../src/client";
import { ErrorCode, serverMessage } from "../src/error";
import { StubMessenger } from "../src/messenger";
import { DeviceInfo } from "../src/platform";
import { Server, ServerConfig } from "../src/server";
import { MemoryStorage } from "../src/storage";
import { Request, Response } from "../src/transport";

suite("App translations", () => {
    const directory = resolve(__dirname, "../../locale/res/translations");
    const readCatalog = (file: string): [string, string][] =>
        JSON.parse(readFileSync(resolve(directory, file), "utf8"));
    const keys = readCatalog("_template.json").map(([key]) => key);
    const placeholders = (value: string) => (value.match(/\{\d+\}/g) || []).sort();

    const markers = (value: string) => (value.match(/\*\*[^*]+\*\*|\[[^\]]+\]/g) || []).map((part) => part[0]).sort();

    for (const file of readdirSync(directory).filter((name) => /^[a-z]+\.json$/.test(name))) {
        test(`${file} preserves keys, placeholders, formatting and the deletion confirmation`, () => {
            const items = readCatalog(file);
            assert.deepEqual(
                items.map(([key]) => key),
                keys
            );
            for (const [source, translation] of items) {
                if (!translation) continue;
                assert.deepEqual(placeholders(translation), placeholders(source), source);
                if (source.includes("**") || source.includes("[Terms of Service]") || source.includes("[log out]")) {
                    assert.deepEqual(markers(translation), markers(source), source);
                }
                if (source.includes("'DELETE'")) assert.ok(translation.includes("DELETE"), source);
            }
        });
    }

    test("loads regional catalogs and switches between cached languages", async () => {
        const previous = getDefaultLanguage();
        try {
            for (const [locale, settings] of [
                ["nl-NL", "Instellingen"],
                ["pt-PT", "Definições"],
                ["zh-TW", "設定"],
                ["zh-CN", "设置"],
                ["zh-Hant", "設定"],
                ["ZH-hAnT-HK", "設定"],
                ["zh-TW-x-test", "設定"],
                ["fr-CA", "Paramètres"],
                ["zh_Hans_SG", "设置"],
                ["no-NO", "Innstillinger"],
                ["nb-NO", "Innstillinger"],
                ["pt-PT", "Definições"],
                ["en-US", "Settings"],
            ]) {
                const before = getDefaultLanguage();
                await loadLanguage(locale, false);
                assert.equal(getDefaultLanguage(), before);
                await loadLanguage(locale);
                assert.equal(translate("Settings"), settings);
            }
        } finally {
            setDefaultLanguage(previous);
        }
    });

    test("unsupported locales leave the selected language unchanged", async () => {
        const previous = getDefaultLanguage();
        try {
            await loadLanguage("de");
            await assert.rejects(loadLanguage("zz-ZZ"));
            assert.equal(getDefaultLanguage(), "de");
        } finally {
            setDefaultLanguage(previous);
        }
    });

    test("inserts placeholder values literally in repeated and reordered positions", () => {
        for (const address of ["a$&@example.org", "a$'@example.org", "a$`@example.org", "a{1}@example.org"]) {
            assert.equal(translate("{1}: {0}, {0} ({2})", address, "To"), `To: ${address}, ${address} ({2})`);
        }
    });

    test("concurrent requests never select a server-wide language", async () => {
        const previous = getDefaultLanguage();
        const server = new Server(
            new ServerConfig(),
            new MemoryStorage(),
            new StubMessenger(),
            undefined,
            [],
            new MemoryAttachmentStorage()
        );
        try {
            setDefaultLanguage("en");
            await Promise.all(
                ["zh-TW", "de"].map(async (locale) => {
                    const request = new Request();
                    request.method = "getAuthInfo";
                    request.device = new DeviceInfo({ locale });
                    await server.handle(request);
                    assert.equal(getDefaultLanguage(), "en");
                })
            );
        } finally {
            setDefaultLanguage(previous);
        }
    });

    test("the client translates known RPC errors without changing the response or error code", async () => {
        const previous = getDefaultLanguage();
        try {
            await loadLanguage("de");
            const response = new Response();
            const client = new Client(
                { account: null, session: null, device: new DeviceInfo() },
                { send: async () => response }
            );
            const code = ErrorCode.AUTHENTICATION_FAILED;
            const key = serverMessage("Incorrect verification code.");
            assert.equal(key, "Incorrect verification code.");
            assert.notEqual(translate(key), key);
            for (const [message, expected] of [
                [key, translate(key)],
                [
                    "Failed to send email to a$&@example.org",
                    translate("Failed to send email to {0}", "a$&@example.org"),
                ],
                [key + " Details", key + " Details"],
                ["", ""],
            ]) {
                response.error = { code, message };
                await assert.rejects(client.call("getAuthInfo"), { code, message: expected });
                assert.deepEqual(response.error, { code, message });
            }
        } finally {
            setDefaultLanguage(previous);
        }
    });
});
