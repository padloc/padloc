import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { FIELD_DEFS, FieldType, openFieldUrl } from "../src/item";
import { getPlatform, setPlatform, StubPlatform } from "../src/platform";

suite("URL field actions", () => {
    test("the list and detail view open web addresses with HTTPS by default", () => {
        const previous = getPlatform();
        const platform = new StubPlatform();
        const opened: string[] = [];
        platform.openExternalUrl = (url) => opened.push(url);
        setPlatform(platform);
        try {
            const open = FIELD_DEFS[FieldType.Url].actions![0].action;
            assert.equal(open, openFieldUrl);
            open("example.test:8443/path?q=1#section");
            open(" HTTPS://example.test ");
            open("http://localhost:3219/");
            assert.deepEqual(opened, [
                "https://example.test:8443/path?q=1#section",
                "https://example.test/",
                "http://localhost:3219/",
            ]);
        } finally {
            setPlatform(previous);
        }
    });

    test("rejects malformed, non-web and credential-bearing addresses", () => {
        for (const address of [
            "",
            "/path",
            "https:///path",
            "not a host",
            "file:///example",
            "javascript:alert(1)",
            "https://name:password@example.test",
            "user@example.test",
            "https://example.test\\@other.test",
        ]) {
            assert.equal(openFieldUrl(address), false);
        }
    });
});
