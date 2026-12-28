// One opportunity per app instance. An unlock screen can be shown many times,
// including while the extension is still restoring an existing session.
export class StartupUnlock {
    private attempted = false;
    private _canceled = false;

    constructor(private readonly ready: Promise<boolean>) {}

    get canceled() {
        return this._canceled;
    }

    cancel() {
        this._canceled = true;
    }

    async tryOnce(view: Window, supported: Promise<boolean>) {
        if (this.attempted || this.canceled) return false;
        this.attempted = true;
        const doc = view.document;
        if (doc.hidden) return false;

        const cancel = () => this.cancel();
        view.addEventListener("blur", cancel);
        view.addEventListener("pointerdown", cancel, true);
        view.addEventListener("keydown", cancel, true);
        doc.addEventListener("visibilitychange", cancel);
        try {
            // A toolbar popup can mount just before Chrome gives it focus.
            // Never leave a focus listener armed on a persistent sidebar.
            if (!doc.hasFocus()) await new Promise<void>((resolve) => view.setTimeout(resolve, 300));
            if (!doc.hasFocus() || this.canceled) return false;
            return (await this.ready) && (await supported) && !this.canceled && !doc.hidden && doc.hasFocus();
        } finally {
            view.removeEventListener("blur", cancel);
            view.removeEventListener("pointerdown", cancel, true);
            view.removeEventListener("keydown", cancel, true);
            doc.removeEventListener("visibilitychange", cancel);
        }
    }
}
