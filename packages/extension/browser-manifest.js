const manifest = require("./src/manifest.json");

function createManifest({ browserTarget, serverUrl, firefoxId, webauthnRpId, inlinePicker, harbor }) {
    if (!["chromium", "firefox", "safari"].includes(browserTarget)) {
        throw new Error("PL_EXTENSION_BROWSER must be chromium, firefox or safari");
    }
    const server = new URL(serverUrl);
    if (harbor && (browserTarget !== "chromium" || !["127.0.0.1", "localhost", "[::1]"].includes(server.hostname))) {
        throw new Error("Harbor requires Chromium and a loopback test server.");
    }
    const matches = ["https://*/*", "http://localhost/*"];
    const result = {
        ...manifest,
        content_scripts: [
            { matches, js: ["passkey-bridge.js"], run_at: "document_start" },
            { matches, js: ["passkey-page.js"], run_at: "document_start", world: "MAIN" },
            // Only the isolated autofill script may run in HTTPS child documents.
            {
                matches: ["https://*/*"],
                js: ["content.js"],
                run_at: "document_start",
                ...(browserTarget === "chromium" ? { all_frames: true } : {}),
            },
        ],
        host_permissions: [
            `${server.protocol}//${server.hostname}/*`,
            ...(browserTarget !== "safari" && webauthnRpId ? [`https://${webauthnRpId}/*`] : []),
        ],
        content_security_policy: {
            extension_pages: `default-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'self'; connect-src 'self' ${server.origin} https://api.pwnedpasswords.com; frame-src 'self' blob:; img-src 'self' blob: data: *`,
        },
    };
    if (browserTarget === "chromium") {
        result.permissions = [...manifest.permissions, "offscreen", "sidePanel", "webNavigation"];
        if (harbor)
            result.content_scripts.push({
                matches: ["http://localhost/*"],
                js: ["content.js"],
                run_at: "document_start",
            });
        if (inlinePicker) {
            result.web_accessible_resources = [
                { resources: ["inline.html"], matches: harbor ? matches : ["https://*/*"] },
            ];
        }
        result.side_panel = { default_path: "sidebar.html" };
    } else {
        delete result.minimum_chrome_version;
    }
    if (browserTarget === "firefox") {
        result.sidebar_action = { default_panel: "sidebar.html", open_at_install: false };
        result.background = { scripts: ["background.js"], persistent: false };
        result.browser_specific_settings = {
            gecko: { strict_min_version: "128.0", ...(firefoxId ? { id: firefoxId } : {}) },
        };
    }
    if (browserTarget === "safari") {
        result.permissions = [...manifest.permissions, "nativeMessaging"];
        const variants = [
            { 128: "icon-dark.png", color_schemes: ["dark"] },
            { 128: "icon.png", color_schemes: ["light"] },
        ];
        result.icon_variants = variants;
        result.action = { ...manifest.action, icon_variants: variants };
        result.browser_specific_settings = { safari: { strict_min_version: "16.4" } };
        // This target is packaged only for macOS. Keep the Safari shortcut map
        // free of keys for platforms that this app does not support.
        result.commands = {
            ...manifest.commands,
            _execute_action: { suggested_key: { mac: manifest.commands._execute_action.suggested_key.mac } },
        };
    }
    return result;
}

module.exports = { createManifest };
