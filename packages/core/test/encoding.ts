import * as encoding from "../src/encoding";
import { ErrorCode } from "../src/error";
import { assert } from "chai";
import { suite, test } from "mocha";

suite("encoding", () => {
    test("unversioned input uses the 4.0.0 format without modifying the input", () => {
        const value = new encoding.Serializable().fromRaw(Object.freeze({}));
        const raw = value.toRaw();
        assert.deepEqual(raw, { kind: "serializable", version: "4.0.0" });
        assert.deepEqual(new encoding.Serializable().fromBytes(value.toBytes()).toRaw(), raw);
    });

    test("rejects unsupported older and newer schemas", () => {
        for (const version of ["3.0.14", "3.1.0", "4.0.1", "99.0.0"]) {
            const error = assert.throws(() => new encoding.Serializable().fromRaw({ version }));
            assert.propertyVal(error, "code", ErrorCode.UNSUPPORTED_VERSION);
        }
    });

    test("rejects unsupported versions in nested records", () => {
        class Container extends encoding.Serializable {
            @encoding.AsSerializable(encoding.Serializable)
            items: encoding.Serializable[] = [];
        }
        const error = assert.throws(() => new Container().fromRaw({ items: [{ version: "5.0.0" }] }));
        assert.propertyVal(error, "code", ErrorCode.UNSUPPORTED_VERSION);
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
