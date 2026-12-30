// Runs synchronously in the popup and sidebar before the first paint.
// The extension CSP requires a packaged script rather than inline JavaScript.
try {
    const theme = localStorage.getItem("padloc-startup-theme");
    if (theme === "light" || theme === "dark") document.documentElement.style.colorScheme = theme;
} catch {
    // The system appearance is the fallback when storage is unavailable.
}
