const { existsSync, readFileSync, readdirSync, copyFileSync, writeFileSync } = require("fs");
const { resolve } = require("path");
const { spawnSync } = require("child_process");

if (process.platform !== "darwin") {
    console.error("Creating the Safari app requires macOS and the full Xcode installation.");
    process.exit(1);
}

const resources = resolve(__dirname, "../dist-safari");
const manifestPath = resolve(resources, "manifest.json");
if (!existsSync(manifestPath) || !JSON.parse(readFileSync(manifestPath, "utf8")).browser_specific_settings?.safari) {
    console.error("Build the Safari extension first with npm run build:safari.");
    process.exit(1);
}

const result = spawnSync(
    "xcrun",
    [
        "safari-web-extension-converter",
        resources,
        "--macos-only",
        "--copy-resources",
        "--no-open",
        "--no-prompt",
        ...(process.argv.includes("--force") ? ["--force"] : []),
        "--project-location",
        resolve(__dirname, "../safari"),
        "--app-name",
        process.env.PL_SAFARI_APP_NAME || "Padloc Safari Extension",
        "--bundle-identifier",
        process.env.PL_SAFARI_BUNDLE_IDENTIFIER || "app.padloc.safari",
    ],
    { stdio: "inherit" }
);
if (result.error) {
    console.error(`Could not run Apple's Safari Web Extension converter: ${result.error.message}`);
}
if (result.status !== 0) {
    process.exit(result.status === null ? 1 : result.status);
}

// Some converter versions derive the containing app ID from the app name,
// independently of --bundle-identifier. Keep both targets in the requested namespace.
const projectRoot = resolve(__dirname, "../safari", process.env.PL_SAFARI_APP_NAME || "Padloc Safari Extension");
const project = readdirSync(projectRoot).find((name) => name.endsWith(".xcodeproj"));
if (!project) {
    throw new Error("Safari converter did not generate an Xcode project.");
}
const bundleId = process.env.PL_SAFARI_BUNDLE_IDENTIFIER || "app.padloc.safari";
const team = process.env.PL_APPLE_DEVELOPMENT_TEAM;

function configureTarget(settings, isExtension, deploymentTarget) {
    settings.PRODUCT_BUNDLE_IDENTIFIER = bundleId + (isExtension ? ".Extension" : "");
    settings.MACOSX_DEPLOYMENT_TARGET = deploymentTarget;
    if (isExtension) settings.CODE_SIGN_ENTITLEMENTS = "Biometric.entitlements";
    if (team) settings.DEVELOPMENT_TEAM = team;
}

copyFileSync(
    resolve(__dirname, "../native/safari/Biometric.entitlements"),
    resolve(projectRoot, "Biometric.entitlements")
);
const modern = resolve(projectRoot, project, "project.xcproj");
if (existsSync(modern)) {
    // Newer converters produce JSON with trailing commas and inline target settings.
    const data = require("json5").parse(readFileSync(modern, "utf8"));
    for (const target of data.targets) {
        const type = target["product-type"];
        if (type !== "application" && type !== "app-extension") continue;
        const settings = target["build-settings"];
        const minimum = settings.MACOSX_DEPLOYMENT_TARGET || data["build-settings"].MACOSX_DEPLOYMENT_TARGET;
        configureTarget(settings, type === "app-extension", Math.max(11, parseFloat(minimum) || 0).toFixed(1));
    }
    writeFileSync(modern, JSON.stringify(data, null, 2) + "\n");
} else {
    const projectFile = resolve(projectRoot, project, "project.pbxproj");
    const parsed = spawnSync("plutil", ["-convert", "json", "-o", "-", projectFile], { encoding: "utf8" });
    if (parsed.status !== 0) throw new Error(parsed.stderr || "Could not read generated Xcode project.");
    const data = JSON.parse(parsed.stdout);
    const { objects } = data;
    const minimum = Math.max(
        11,
        ...Object.values(objects).map((o) => parseFloat(o.buildSettings?.MACOSX_DEPLOYMENT_TARGET) || 0)
    ).toFixed(1);
    for (const target of Object.values(objects)) {
        const type = target.productType;
        if (type !== "com.apple.product-type.application" && type !== "com.apple.product-type.app-extension") continue;
        for (const configId of objects[target.buildConfigurationList].buildConfigurations) {
            configureTarget(objects[configId].buildSettings, type === "com.apple.product-type.app-extension", minimum);
        }
    }
    const converted = spawnSync("plutil", ["-convert", "xml1", "-o", projectFile, "-"], {
        input: JSON.stringify(data),
        encoding: "utf8",
    });
    if (converted.status !== 0) throw new Error(converted.stderr || "Could not convert generated Xcode project.");
}

// Keep native code tracked outside the converter's generated output.
const appName = process.env.PL_SAFARI_APP_NAME || "Padloc Safari Extension";
copyFileSync(
    resolve(__dirname, "../native/safari/SafariWebExtensionHandler.swift"),
    resolve(projectRoot, `${appName} Extension/SafariWebExtensionHandler.swift`)
);
const controller = resolve(projectRoot, appName, "ViewController.swift");
writeFileSync(
    controller,
    readFileSync(controller, "utf8").replace(
        /let extensionBundleIdentifier = ".*"/,
        `let extensionBundleIdentifier = "${bundleId}.Extension"`
    )
);
