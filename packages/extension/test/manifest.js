const assert = require("assert").strict;
const { createManifest } = require("../browser-manifest");

const build = (browserTarget) =>
    createManifest({ browserTarget, serverUrl: "https://vault.example:8443/api", firefoxId: "test@example.com" });
const safari = build("safari");
assert.equal(safari.manifest_version, 3);
assert.deepEqual(safari.background, { service_worker: "background.js" });
assert.equal(safari.minimum_chrome_version, undefined);
assert.deepEqual(safari.browser_specific_settings, { safari: { strict_min_version: "16.4" } });
assert.deepEqual(safari.commands._execute_action.suggested_key, { mac: "Command+Shift+P" });
assert.equal(safari.action.default_popup, "popup.html");
assert.ok(safari.permissions.includes("nativeMessaging"));
assert.deepEqual(safari.host_permissions, ["https://vault.example/*"]);
assert.ok(safari.content_security_policy.extension_pages.includes("https://vault.example:8443"));
assert.ok(!safari.content_security_policy.extension_pages.includes("unsafe-eval"));

// Creating a Safari manifest must not mutate the shared Chromium manifest.
const chromium = build("chromium");
assert.deepEqual(chromium.background, { service_worker: "background.js" });
assert.equal(chromium.minimum_chrome_version, "127");
assert.ok(chromium.commands._execute_action.suggested_key.windows);
assert.equal(chromium.browser_specific_settings, undefined);
assert.ok(!chromium.permissions.includes("nativeMessaging"));
assert.deepEqual(safari.content_scripts, [
    {
        matches: ["https://*/*", "http://localhost/*"],
        js: ["passkey-bridge.js"],
        run_at: "document_start",
    },
    {
        matches: ["https://*/*", "http://localhost/*"],
        js: ["passkey-page.js"],
        run_at: "document_start",
        world: "MAIN",
    },
    { matches: ["https://*/*"], js: ["content.js"], run_at: "document_start" },
]);
assert.ok(chromium.permissions.includes("webNavigation"));
assert.deepEqual(chromium.content_scripts, [
    safari.content_scripts[0],
    safari.content_scripts[1],
    { matches: ["https://*/*"], js: ["content.js"], run_at: "document_start", all_frames: true },
]);
const experiment = createManifest({
    browserTarget: "chromium",
    serverUrl: "http://127.0.0.1:3218",
    inlinePicker: true,
});
assert.deepEqual(experiment.permissions, chromium.permissions);
assert.deepEqual(experiment.content_scripts, chromium.content_scripts);
assert.deepEqual(experiment.web_accessible_resources, [{ resources: ["inline.html"], matches: ["https://*/*"] }]);
const demo = { browserTarget: "chromium", serverUrl: "http://127.0.0.1:3218", inlinePicker: true, harbor: true };
assert.throws(() => createManifest({ ...demo, browserTarget: "firefox" }), /loopback/);
assert.throws(() => createManifest({ ...demo, serverUrl: "https://vault.example" }), /loopback/);
const harbor = createManifest(demo);
assert.deepEqual(harbor.content_scripts, [
    ...chromium.content_scripts,
    { matches: ["http://localhost/*"], js: ["content.js"], run_at: "document_start" },
]);
assert.deepEqual(harbor.web_accessible_resources, [
    { resources: ["inline.html"], matches: ["https://*/*", "http://localhost/*"] },
]);
const firefox = build("firefox");
assert.deepEqual(chromium.side_panel, { default_path: "sidebar.html" });
assert.ok(chromium.permissions.includes("sidePanel"));
assert.deepEqual(firefox.sidebar_action, { default_panel: "sidebar.html", open_at_install: false });
for (const manifest of [chromium, firefox, safari]) {
    assert.equal(manifest.permissions.includes("favicon"), manifest === chromium);
    assert.equal(manifest.web_accessible_resources, undefined);
    assert.deepEqual(Object.keys(manifest.commands), ["_execute_action"]);
    for (const permission of ["activeTab", "scripting"]) assert.ok(!manifest.permissions.includes(permission));
    assert.equal(manifest.action.default_popup, "popup.html");
    if (manifest !== chromium) {
        assert.equal(manifest.side_panel, undefined);
        assert.ok(!manifest.permissions.includes("sidePanel"));
    }
    if (manifest !== firefox) assert.equal(manifest.sidebar_action, undefined);
}
assert.ok(!firefox.permissions.includes("nativeMessaging"));
assert.deepEqual(firefox.content_scripts, safari.content_scripts);
assert.deepEqual(firefox.background, { scripts: ["background.js"] });
assert.equal(firefox.browser_specific_settings.gecko.id, "test@example.com");
assert.equal(firefox.browser_specific_settings.safari, undefined);
assert.throws(() => build("unknown"), /PL_EXTENSION_BROWSER/);
const biometric = createManifest({
    browserTarget: "chromium",
    serverUrl: "https://api.example.com",
    webauthnRpId: "vault.example.com",
});
assert.deepEqual(biometric.host_permissions, ["https://api.example.com/*", "https://vault.example.com/*"]);
const firefoxBiometric = createManifest({
    browserTarget: "firefox",
    serverUrl: "https://api.example.com",
    firefoxId: "test@example.com",
    webauthnRpId: "vault.example.com",
});
assert.deepEqual(firefoxBiometric.host_permissions, ["https://api.example.com/*", "https://vault.example.com/*"]);
// Older Firefox remains installable, with biometrics gated at runtime.
assert.equal(firefoxBiometric.browser_specific_settings.gecko.strict_min_version, "128.0");
const { firefoxWebAuthnOrigin } = require("../scripts/firefox-webauthn-origin");
assert.equal(
    firefoxWebAuthnOrigin("abc"),
    "moz-extension://lkhibglpipabmpokebebeanofnkocccdlaadgbkdjgbhhkjmlebappgbpcaabfkn"
);
assert.throws(() => firefoxWebAuthnOrigin(""), /add-on ID/);
assert.ok(chromium.permissions.includes("offscreen"));
assert.ok(!firefox.permissions.includes("offscreen"));
assert.ok(!safari.permissions.includes("offscreen"));
assert.deepEqual(safari.action.icon_variants, [
    { 128: "icon-dark.png", color_schemes: ["dark"] },
    { 128: "icon.png", color_schemes: ["light"] },
]);
console.log("Chromium, Firefox and Safari manifest checks passed.");
