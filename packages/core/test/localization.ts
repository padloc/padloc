import { getDefaultLanguage, loadLanguage, setDefaultLanguage, translate } from "@padloc/locale/src/translate";
import { assert } from "chai";
import { suite, test } from "mocha";
import "../src/platform";
import { App } from "../src/app";
import { ErrorCode } from "../src/error";
import { Response } from "../src/transport";

suite("Localization", () => {
    for (const address of ["a$&@example.org", "a$'@example.org", "a$`@example.org", "a{1}@example.org"]) {
        test(`inserts ${address} literally in repeated and reordered placeholders`, () => {
            assert.equal(translate("{1}: {0}, {0} ({2})", address, "To"), `To: ${address}, ${address} ({2})`);
        });
    }

    test("the Macedonian confirmation prompt retains the required DELETE token", async () => {
        const previous = getDefaultLanguage();
        try {
            await loadLanguage("mk", false);
            setDefaultLanguage("mk");
            assert.include(translate("Type 'DELETE' to confirm"), "DELETE");
        } finally {
            setDefaultLanguage(previous);
        }
    });

    test("localizes recognized RPC errors and preserves unknown messages and error codes", async () => {
        const previous = getDefaultLanguage();
        const generic =
            "Something went wrong while we were processing your request. " +
            "Our team has been notified and will resolve the problem as soon as possible!";
        try {
            await loadLanguage("de", false);
            setDefaultLanguage("de");
            assert.notEqual(translate(generic), generic);
            for (const [message, expected] of [
                [generic, translate(generic)],
                ["Failed to send email to a$&@example.org", translate("Failed to send email to {0}", "a$&@example.org")],
                [generic + " Details", generic + " Details"],
            ]) {
                const response = new Response();
                response.error = { code: ErrorCode.SERVER_ERROR, message };
                const app = new App({ send: async () => response });
                const error = await app.api.getAuthInfo().catch((err) => err);
                assert.equal(error.code, ErrorCode.SERVER_ERROR);
                assert.equal(error.message, expected);
            }
        } finally {
            setDefaultLanguage(previous);
        }
    });
});
