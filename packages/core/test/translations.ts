import { strict as assert } from "assert";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";
import { suite, test } from "mocha";
import { getDefaultLanguage, loadLanguage, setDefaultLanguage, translate } from "@padloc/locale/src/translate";

suite("App translations", () => {
    const directory = resolve(__dirname, "../../locale/res/translations");
    const placeholders = (value: string) => (value.match(/\{\d+\}/g) || []).sort();

    for (const file of readdirSync(directory).filter((name) => /^[a-z]+\.json$/.test(name))) {
        test(`${file} preserves placeholders and the literal deletion confirmation`, () => {
            const items: [string, string][] = JSON.parse(readFileSync(resolve(directory, file), "utf8"));
            for (const [source, translation] of items) {
                if (!translation) continue;
                assert.deepEqual(placeholders(translation), placeholders(source), source);
                if (source.includes("'DELETE'")) assert.ok(translation.includes("DELETE"), source);
            }
        });
    }

    test("loads regional Dutch, Portuguese and Traditional Chinese catalogs", async () => {
        const previous = getDefaultLanguage();
        try {
            for (const [locale, settings] of [
                ["nl-NL", "Instellingen"],
                ["pt-PT", "Definições"],
                ["zh-TW", "設定"],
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
});
