import { setPlatform } from "@padloc/core/src/platform";
import { WebPlatform } from "@padloc/app/src/lib/platform";

const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
function updateFavicon() {
    const favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    if (favicon) favicon.href = systemTheme.matches ? "/favicon-dark.png" : "/favicon.png";
}
updateFavicon();
systemTheme.addEventListener("change", updateFavicon);

if (window.location.search !== "?spinner") {
    (async () => {
        setPlatform(new WebPlatform());

        await import("@padloc/app/src/register-extendables");

        window.onload = () => {
            const app = document.createElement("pl-app");
            document.body.appendChild(app);
        };
    })();
}
