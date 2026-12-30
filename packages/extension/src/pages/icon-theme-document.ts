import browser from "webextension-polyfill";

const scheme = matchMedia("(prefers-color-scheme: dark)");
let last: boolean | undefined;
function report() {
    if (last === scheme.matches) return;
    last = scheme.matches;
    void browser.runtime.sendMessage({ type: "icon-theme", dark: last }).catch(() => {
        last = undefined;
    });
}

scheme.addEventListener("change", report);
// Offscreen documents can skip change events when Chromium isn't painting frames.
setInterval(report, 5000);
browser.runtime.onMessage.addListener((message: unknown) => {
    if (message === "read-icon-theme") {
        last = undefined;
        report();
    }
});
report();
