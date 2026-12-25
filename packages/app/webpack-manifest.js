const { createHash } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const sharp = require("sharp");

function hash(bytes) {
    return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

module.exports = function webManifest(name, iconPath, darkIconPath) {
    return {
        apply(compiler) {
            const { Compilation, sources } = compiler.webpack;
            compiler.hooks.thisCompilation.tap("WebManifest", (compilation) => {
                compilation.fileDependencies.add(iconPath);
                compilation.hooks.processAssets.tapPromise(
                    { name: "WebManifest", stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
                    async () => {
                        const icons = [];
                        const image = sharp(iconPath);
                        for (const size of [512, 384, 256, 192, 128, 96]) {
                            const sizes = `${size}x${size}`;
                            const png = await image.clone().resize(size, size).png().toBuffer();
                            const filename = `icon_${sizes}.${hash(png)}.png`;
                            compilation.emitAsset(filename, new sources.RawSource(png));
                            if (size === 256) {
                                compilation.emitAsset("favicon.png", new sources.RawSource(png));
                                if (darkIconPath) {
                                    const hasDarkIcon = existsSync(darkIconPath);
                                    const dependencies = hasDarkIcon
                                        ? compilation.fileDependencies
                                        : compilation.missingDependencies;
                                    dependencies.add(darkIconPath);
                                    const darkIcon = hasDarkIcon ? readFileSync(darkIconPath) : png;
                                    compilation.emitAsset("favicon-dark.png", new sources.RawSource(darkIcon));
                                }
                            }
                            icons.push({ src: filename, sizes, type: "image/png" });
                        }
                        const manifest = JSON.stringify({
                            icons,
                            name,
                            short_name: name,
                            orientation: "portrait",
                            display: "standalone",
                            start_url: ".",
                        });
                        const filename = `manifest.${hash(manifest)}.json`;
                        compilation.emitAsset(filename, new sources.RawSource(manifest));
                        HtmlWebpackPlugin.getHooks(compilation).alterAssetTags.tap("WebManifest", (data) => {
                            data.assetTags.meta.push(
                                HtmlWebpackPlugin.createHtmlTagObject("link", {
                                    rel: "manifest",
                                    href: data.publicPath + filename,
                                })
                            );
                            return data;
                        });
                    }
                );
            });
        },
    };
};
