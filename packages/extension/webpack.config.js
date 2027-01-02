const { existsSync } = require("fs");
const { resolve, join } = require("path");
const { EnvironmentPlugin, optimize } = require("webpack");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const { CleanWebpackPlugin } = require("clean-webpack-plugin");
const { createManifest } = require("./browser-manifest");
const sharp = require("sharp");
const { version } = require("./package.json");

const serverUrl = process.env.PL_SERVER_URL || `http://0.0.0.0:${process.env.PL_SERVER_PORT || 3000}`;
const browserTarget = process.env.PL_EXTENSION_BROWSER || "chromium";
const harbor = process.env.PL_EXTENSION_HARBOR === "1";
const inlinePicker =
    process.env.PL_EXTENSION_INLINE_PICKER === undefined
        ? browserTarget === "chromium"
        : process.env.PL_EXTENSION_INLINE_PICKER === "1";
const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(serverUrl).hostname);
if (harbor && process.env.NODE_ENV === "production") throw new Error("Harbor requires a development build.");
if (inlinePicker && browserTarget !== "chromium") throw new Error("The inline picker requires Chromium.");
if (process.env.PL_EXTENSION_AUTOFILL_DEBUG === "1" && (!loopback || process.env.NODE_ENV === "production")) {
    throw new Error("Autofill diagnostics require a development build and a loopback test server.");
}
const browserManifest = createManifest({
    browserTarget,
    serverUrl,
    inlinePicker,
    harbor,
    firefoxId: process.env.PL_WEB_EXTENSION_FIREFOX_ID,
    webauthnRpId: process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID,
});
const outputDir = resolve(__dirname, browserTarget === "chromium" ? "dist" : `dist-${browserTarget}`);
const extensionCsp = browserManifest.content_security_policy.extension_pages;
const rootDir = resolve(__dirname, "../..");
const assetsDir = resolve(rootDir, process.env.PL_ASSETS_DIR || "assets");

const { name, terms_of_service, web_extension } = require(join(assetsDir, "manifest.json"));

const ui = {
    name: "ui",
    entry: {
        ...(browserTarget === "chromium"
            ? { "icon-theme": resolve(__dirname, "src/pages/icon-theme-document.ts") }
            : {}),
        ...(inlinePicker ? { inline: resolve(__dirname, "src/pages/inline/frame.ts") } : {}),
        "startup-theme": resolve(__dirname, "src/pages/startup-theme.ts"),
        popup: resolve(__dirname, "src/pages/index.ts"),
        content: resolve(__dirname, "src/content/index.ts"),
        "passkey-page": resolve(__dirname, "src/content/passkeys/page.ts"),
        "passkey-bridge": resolve(__dirname, "src/content/passkeys/bridge.ts"),
    },
    output: {
        path: outputDir,
        filename: "[name].js",
        chunkFilename: "[name].chunk.js",
        publicPath: "/",
    },
    mode: "development",
    // Serializable.kind uses class names in storage keys and API payloads.
    optimization: { minimize: false },
    devtool: "source-map",
    stats: "minimal",
    resolve: {
        extensions: [".ts", ".js", ".css", ".svg", ".png", ".jpg"],
        alias: {
            assets: assetsDir,
        },
    },
    module: {
        rules: [
            {
                test: /\.ts$/,
                loader: "ts-loader",
            },
            {
                test: /\.css$/,
                use: ["style-loader", "css-loader"],
            },
            {
                test: /\.(woff|woff2|eot|ttf|otf|webp|svg|png)$/,
                loader: "file-loader",
                options: {
                    name: "[name].[ext]",
                },
            },
            {
                test: /\.txt|md$/i,
                use: "raw-loader",
            },
        ],
    },
    plugins: [
        new EnvironmentPlugin({
            PL_GEOIP_ENABLED: "true",
            PL_GEOIP_ATTRIBUTION_TEXT: "",
            PL_GEOIP_ATTRIBUTION_URL: "",
            PL_APP_NAME: name,
            PL_EXTENSION_BROWSER: browserTarget,
            PL_EXTENSION_AUTOFILL_DEBUG: "0",
            PL_EXTENSION_INLINE_PICKER: inlinePicker ? "1" : "0",
            PL_EXTENSION_HARBOR: "0",
            PL_WEB_EXTENSION_FIREFOX_ID: process.env.PL_WEB_EXTENSION_FIREFOX_ID || "",
            PL_WEB_EXTENSION_WEBAUTHN_RP_ID: process.env.PL_WEB_EXTENSION_WEBAUTHN_RP_ID || "",
            PL_FIREFOX_VERIFICATION_ORIGIN: process.env.PL_WEB_EXTENSION_FIREFOX_ID
                ? require("./scripts/firefox-webauthn-origin").firefoxWebAuthnOrigin(
                      process.env.PL_WEB_EXTENSION_FIREFOX_ID
                  )
                : "",
            PL_SERVER_URL: serverUrl,
            PL_BILLING_ENABLED: null,
            PL_BILLING_DISABLE_PAYMENT: null,
            PL_BILLING_STRIPE_PUBLIC_KEY: null,
            PL_SUPPORT_EMAIL: "support@padloc.app",
            PL_VERSION: version,
            PL_VENDOR_VERSION: version,
            PL_DISABLE_SW: true,
            PL_TERMS_OF_SERVICE: terms_of_service,
        }),
        new CleanWebpackPlugin(),
        ...(inlinePicker
            ? [
                  new HtmlWebpackPlugin({
                      filename: "inline.html",
                      chunks: ["inline"],
                      template: resolve(__dirname, "src/pages/inline/frame.html"),
                  }),
              ]
            : []),
        ...(browserTarget === "chromium"
            ? [
                  new HtmlWebpackPlugin({
                      filename: "icon-theme.html",
                      chunks: ["icon-theme"],
                      templateContent: "<!doctype html><title>Padloc toolbar appearance</title>",
                  }),
              ]
            : []),
        ...(browserTarget === "safari" ? ["popup"] : ["popup", "sidebar"]).map(
            (view) =>
                new HtmlWebpackPlugin({
                    title: name,
                    // Preserve light-dark() in the startup theme.
                    minify: false,
                    template: resolve(__dirname, "src/pages/index.html"),
                    chunks: ["popup"],
                    filename: view + ".html",
                    meta: {
                        "Content-Security-Policy": {
                            "http-equiv": "Content-Security-Policy",
                            content: extensionCsp,
                        },
                    },
                })
        ),
        {
            apply(compiler) {
                if (harbor && compiler.options.mode !== "development")
                    throw new Error("Harbor requires a development build.");
                compiler.hooks.emit.tapPromise("Web Extension Manifest", async (compilation) => {
                    const jsonString = JSON.stringify(
                        {
                            ...browserManifest,
                            version: `${process.env.PL_VENDOR_VERSION || version}.${process.env.RELEASE_BUILD || "0"}`,
                            ...(browserTarget === "chromium"
                                ? { version_name: process.env.PL_VENDOR_VERSION || version }
                                : {}),
                            name: web_extension?.name || name,
                            description: web_extension?.description || `${name} Browser Extension`,
                        },
                        null,
                        4
                    );

                    compilation.assets["manifest.json"] = {
                        source: () => jsonString,
                        size: () => jsonString.length,
                    };

                    const light = resolve(assetsDir, "app-icon.png");
                    const dark = resolve(assetsDir, "favicon-dark.png");
                    for (const [suffix, source] of [
                        ["", light],
                        ["-dark", existsSync(dark) ? dark : light],
                    ]) {
                        const icon = sharp(source).resize(128, 128);
                        for (const grayscale of [false, true]) {
                            const image = await icon.clone().grayscale(grayscale).png().toBuffer();
                            compilation.assets[`icon${grayscale ? "-grayscale" : ""}${suffix}.png`] = {
                                source: () => image,
                                size: () => image.length,
                            };
                        }
                    }

                    return true;
                });
            },
        },
    ],
    devServer: {
        contentBase: resolve(__dirname, "dist"),
        historyApiFallback: true,
        host: "0.0.0.0",
        port: process.env.PL_EXT_PORT || 8090,
    },
};

// Bundle every background dependency (including translations) into one file.
// Workers cannot use DOM script loaders, and late importScripts is disallowed
// after service worker installation. Safari uses the same worker bundle, and
// Firefox uses it in an event page.
const background = {
    name: "background",
    dependencies: ["ui"],
    target: "webworker",
    entry: { background: resolve(__dirname, "src/background/index.ts") },
    output: { ...ui.output, publicPath: "" },
    mode: ui.mode,
    optimization: ui.optimization,
    devtool: ui.devtool,
    stats: ui.stats,
    resolve: ui.resolve,
    module: ui.module,
    plugins: [ui.plugins[0], new optimize.LimitChunkCountPlugin({ maxChunks: 1 })],
};

module.exports = [ui, background];
