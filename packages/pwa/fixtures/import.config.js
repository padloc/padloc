// From the repository root: npm run demo:import --workspace @padloc/pwa
const { resolve } = require("path");
process.env.PL_PWA_PORT = "9082";
process.env.PL_PWA_URL = "http://localhost:9082";
process.env.PL_SERVER_URL = "/unused";
const config = require("../webpack.config")({ WEBPACK_SERVE: true });
module.exports = {
    ...config,
    entry: resolve(__dirname, "import.ts"),
    devServer: {
        ...config.devServer,
        host: "localhost",
        hot: false,
        liveReload: false,
        static: { directory: resolve(__dirname, "import-samples"), publicPath: "/samples" },
        headers: { "Content-Security-Policy": "connect-src 'self'; img-src 'self' blob: data:" },
    },
};
