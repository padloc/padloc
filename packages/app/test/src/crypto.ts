import { assert } from "chai";
import { suite, test } from "mocha";
import { cryptoProviderSpec } from "@padloc/core/src/spec/crypto";
import { WebCryptoProvider } from "../../src/lib/crypto";

suite("WebCryptoProvider", () => {
    cryptoProviderSpec(new WebCryptoProvider())(test, assert);
});
