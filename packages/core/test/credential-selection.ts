import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { Field, FieldType, VaultItem } from "../src/item";
import { loginPair, loginOrigin, loginOptions, preferredLoginOptions } from "../src/credential-selection";
import { parseTotpSetup } from "../src/otp";

suite("login destination", () => {
    test("requires explicit HTTPS origins and preserves non-default ports", () => {
        assert.equal(loginOrigin("EXAMPLE.com"), "https://example.com");
        assert.equal(loginOrigin("https://example.com:443/a"), "https://example.com");
        assert.equal(loginOrigin("example.com:8080"), "https://example.com:8080");
        for (const value of [
            "http://example.com",
            "*.example.com",
            "https://name@example.com",
            "https:///example.com",
            "example.com/path",
            "data:,",
            "https://*.co.uk",
            "//example.com",
        ])
            assert.equal(loginOrigin(value), undefined, value);
    });
    test("never treats a plain label as an identifier or guesses between credentials", () => {
        const origin = "https://example.com";
        const item = new VaultItem({
            fields: [
                new Field({ type: FieldType.Url, value: origin }),
                new Field({ type: FieldType.Text, name: "Username", value: "private text" }),
                new Field({ type: FieldType.Password, value: "secret" }),
            ],
        });
        assert.equal(loginPair(item, origin), undefined);
        assert.deepEqual(
            loginOptions(item, origin, "login").map((option) => option.action),
            ["password"]
        );
        assert.deepEqual(loginOptions(item, origin, "username"), []);
        item.fields.push(new Field({ type: FieldType.Email, value: "test@example.com" }));
        assert.equal(loginPair(item, "https://www.example.com"), undefined);
        assert.deepEqual(loginPair(item, origin), { username: item.fields[3], password: item.fields[2] });
        item.fields.push(new Field({ type: FieldType.Email, value: "other@example.com" }));
        assert.equal(loginPair(item, origin), undefined);
        item.fields.pop();
        item.fields.push(new Field({ type: FieldType.Password, value: "another" }));
        assert.equal(loginPair(item, origin), undefined);
    });
});

suite("login options", () => {
    test("only offers compatible typed fields and never guesses a pair between duplicate passwords", () => {
        const origin = "https://example.com";
        const item = new VaultItem({
            fields: [
                new Field({ type: FieldType.Url, value: origin }),
                new Field({ type: FieldType.Username, name: "Handle", value: "user" }),
                new Field({ type: FieldType.Email, name: "Mail", value: "user@example.com" }),
                new Field({ type: FieldType.Text, name: "Password", value: "private text" }),
                new Field({ type: FieldType.Password, name: "Current", value: "secret" }),
                new Field({ type: FieldType.Totp, name: "Code", value: "seed" }),
            ],
        });
        const fields = (action: Parameters<typeof loginOptions>[2]) =>
            loginOptions(item, origin, action).map((o) => o.index);
        assert.deepEqual(fields("login"), [undefined, 1, 2, 4]);
        assert.deepEqual(fields("username"), [1, 2]);
        assert.deepEqual(fields("email"), [2]);
        assert.equal(loginOptions(item, origin, "login", true).find((f) => f.manualText)?.index, 3);
        for (const step of ["email", "password", "totp"] as const)
            assert.ok(!loginOptions(item, origin, step, true).some((f) => f.manualText));
        assert.deepEqual(fields("password"), [4]);
        assert.deepEqual(fields("totp"), [5]);
        item.fields.push(new Field({ type: FieldType.Password, name: "Additional", value: "secret2" }));
        assert.deepEqual(fields("login"), [1, 2, 4, 6]);
        assert.deepEqual(loginOptions(item, "https://other.example", "login"), []);
    });
});

suite("preferred login fields", () => {
    test("keeps duplicate typed usernames ambiguous and excludes manual text", () => {
        const item = new VaultItem({
            fields: [FieldType.Text, FieldType.Email, FieldType.Username, FieldType.Username].map(
                (type) => new Field({ type, value: "user" })
            ),
        });
        const options = item.fields.map((_, index) => ({ action: "username", index, manualText: index === 0 }));
        assert.deepEqual(preferredLoginOptions(item, options, "username"), options.slice(2));
        assert.deepEqual(preferredLoginOptions(item, options.slice(0, 2), "username"), [options[1]]);
        assert.deepEqual(preferredLoginOptions(item, options, "password"), []);
    });
});

suite("TOTP provisioning", () => {
    const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const uri = "otpauth://totp/Example%3ADemo?secret=" + key + "&issuer=Example";
    test("rejects ambiguous, unsupported and malformed provisioning data", () => {
        assert.deepEqual(parseTotpSetup(uri + "&digits=6&period=30&algorithm=SHA1", false), {
            secret: key,
            account: "Demo",
        });
        assert.equal(parseTotpSetup(key.toLowerCase(), true)?.secret, key);
        assert.equal(parseTotpSetup("123456", true), undefined);
        for (const value of [
            key,
            uri.replace("totp", "hotp"),
            uri.replace(key, key + "B"),
            uri + "&digits=8",
            uri + "&period=60",
            uri + "&algorithm=SHA256",
            uri + "&secret=" + key,
            uri + "&counter=10",
            uri.replace("Demo", "%E2%80%AE"),
            uri.replace("totp/", "totp@evil/"),
        ]) {
            assert.equal(parseTotpSetup(value, false), undefined);
        }
    });
});
