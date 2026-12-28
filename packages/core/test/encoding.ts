import * as encoding from "../src/encoding";
import { ErrorCode } from "../src/error";
import { assert } from "chai";
import { suite, test } from "mocha";

suite("encoding", () => {
    test("unversioned input uses the 4.0.0 baseline and older targets cannot downgrade it", () => {
        const value = new encoding.Serializable().fromRaw({});
        assert.equal(value.toRaw().version, "4.0.0");
        assert.deepEqual(value.toRaw("3.1.0"), value.toRaw());
    });

    test("rejects unsupported older and newer schemas", () => {
        for (const version of ["3.0.14", "3.1.0", "99.0.0"]) {
            const error = assert.throws(() => new encoding.Serializable().fromRaw({ version }));
            assert.propertyVal(error, "code", ErrorCode.UNSUPPORTED_VERSION);
        }
    });

    test("stringToBase64", () => {
        const input = "Hello World";
        assert.equal(encoding.stringToBase64(input), "SGVsbG8gV29ybGQ");
        assert.equal(encoding.stringToBase64(input, false), "SGVsbG8gV29ybGQ=");
    });

    test("base64ToString", () => {
        assert.equal(encoding.base64ToString("SGVsbG8gV29ybGQ="), "Hello World");
        assert.equal(encoding.base64ToString("SGVsbG8gV29ybGQ"), "Hello World");
    });
});
