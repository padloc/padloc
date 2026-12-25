import { getCurrentWindow } from "@tauri-apps/api/window";
import { setPlatform } from "@padloc/core/src/platform";
import { TauriPlatform, isMobile } from "./platform";
import { initializeExternalLinks } from "./links";

function syncMacTitleBar() {
    const currentWindow = getCurrentWindow();
    const update = async () => {
        try {
            const fullscreen = await currentWindow.isFullscreen();
            document.documentElement.classList.toggle("fullscreen", fullscreen);
        } catch (error) {
            console.warn("Unable to read fullscreen state", error);
        }
    };

    let timer: number;
    window.addEventListener("resize", () => {
        window.clearTimeout(timer);
        // macOS can finish exiting fullscreen after the last resize event.
        timer = window.setTimeout(update, 800);
        void update();
    });
    void update();
}

function createApp() {
    const app = document.createElement("pl-app");
    document.body.appendChild(app);
    window.app.loaded.then(() => {
        if (process.env.PL_PLATFORM === "darwin" || process.env.PL_PLATFORM === "macos") {
            document.documentElement.classList.add("macos");
            syncMacTitleBar();
        }
        document.body.classList.remove("starting");
        const syncTheme = () => {
            const { theme } = window.app.state.settings;
            const scheme = theme === "auto" ? "" : theme;
            if (document.documentElement.style.colorScheme === scheme) return;
            document.documentElement.style.colorScheme = scheme;
            try {
                localStorage.setItem("padloc-startup-theme", theme);
            } catch {
                // The startup hint is optional.
            }
        };
        syncTheme();
        window.app.subscribe(syncTheme);
    });
    if (isMobile) {
        import("./lifecycle")
            .then(({ initializeLifecycle }) => initializeLifecycle())
            .catch((error) => console.error("Unable to initialize mobile lifecycle", error));
    }
    if (process.env.NODE_ENV === "production" && !isMobile) {
        checkForUpdates().catch((error) => console.warn("Unable to check for updates", error));
    }
}

(async () => {
    const platform = new TauriPlatform();
    setPlatform(platform);
    initializeExternalLinks();

    if (process.env.PL_PLATFORM === "ios" || process.env.PL_PLATFORM === "android") {
        try {
            const { migrateCordovaStorage } = await import("./migration");
            const marker = await migrateCordovaStorage();
            platform.legacyBiometricAuthenticatorId = marker.legacyBiometricAuthenticatorId;
        } catch {
            // Do not initialize App: its normal load path can persist a blank
            // state after a storage error. Preserve both origins for recovery.
            const message = document.createElement("div");
            message.style.cssText = "padding:80px 24px;max-width:36em;margin:auto;font:18px system-ui";
            const text = document.createElement("p");
            text.textContent =
                "Padloc could not safely restore local data from the previous app. Your original data has been kept. Please retry, or contact support if the problem continues.";
            const retry = document.createElement("button");
            retry.textContent = "Retry";
            retry.onclick = () => location.reload();
            message.append(text, retry);
            document.body.replaceChildren(message);
            // This screen displays no vault data. Keep it usable if the user
            // backgrounds and returns before the normal lifecycle starts.
            const { getBackgroundState, completeResume, onResume } = await import("../plugins/privacy-cover/guest-js");
            const revealError = async () => {
                try {
                    const state = await getBackgroundState();
                    if (!state.inactive) await completeResume(state.generation);
                } catch {
                    /* Leave the native cover in place on IPC failure. */
                }
            };
            onResume(revealError);
            void revealError();
            return;
        }
    }

    await import("@padloc/app/src/elements/app");

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", createApp);
    } else {
        createApp();
    }
})();

async function checkForUpdates() {
    const { check } = await import("@tauri-apps/plugin-updater");
    const { translate } = await import("@padloc/locale/src/translate");
    const { confirm, alert } = await import("@padloc/app/src/lib/dialog");
    const update = await check();
    if (!update) {
        return;
    }
    try {
        if (
            !(await confirm(`Padloc ${update.version} is available. Download and install it?`, "Update", "Later", {
                title: translate("Update Available"),
                icon: "download",
            }))
        ) {
            return;
        }
        await update.downloadAndInstall();
        if (
            await confirm("The update is installed. Restart Padloc to use it?", "Restart", "Later", {
                title: translate("Restart Padloc"),
                icon: "refresh",
            })
        ) {
            const { relaunch } = await import("@tauri-apps/plugin-process");
            await relaunch();
        }
    } catch (error) {
        console.warn("Unable to install update", error);
        await alert("The update could not be installed. Please try again later.", {
            title: translate("Update Failed"),
            type: "warning",
        });
    } finally {
        await update.close();
    }
}
