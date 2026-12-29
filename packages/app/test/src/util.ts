import { strict as assert } from "node:assert";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { suite, test } from "mocha";
import { loadScript } from "../../src/lib/util";

suite("loadScript", () => {
    test("loads a local script once and returns the exported global", async () => {
        const src = pathToFileURL(resolve(__dirname, "../res/my-script.js")).href;
        const { window } = new JSDOM("", {
            runScripts: "dangerously",
            resources: "usable",
        });
        Object.assign(globalThis, { window, document: window.document });
        try {
            const first = loadScript(src, "myscript");
            assert.equal(loadScript(src, "myscript"), first);
            assert.equal(await first, "Hello World!");
            assert.equal(window.document.scripts.length, 1);
        } finally {
            Reflect.deleteProperty(globalThis, "window");
            Reflect.deleteProperty(globalThis, "document");
            window.close();
        }
    });
});
