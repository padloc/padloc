// From the repository root: npm run demo:company --workspace @padloc/pwa
const { resolve } = require("path");
process.env.PL_PWA_PORT = "9081";
process.env.PL_PWA_URL = "http://localhost:9081";
process.env.PL_SERVER_URL = "/unused";
const config = require("../webpack.config")({ WEBPACK_SERVE: true });
module.exports = {
    ...config,
    entry: resolve(__dirname, "company.ts"),
    devServer: { ...config.devServer, host: "localhost", hot: false, liveReload: false },
};
