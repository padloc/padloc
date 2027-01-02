// One opportunity per app instance, even if the unlock screen appears more than once.
export class StartupUnlock {
    private attempted = false;
    private _canceled = false;
    waitForFocus?: (view: Window) => Promise<void>;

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
            if (!doc.hasFocus() && this.waitForFocus) await this.waitForFocus(view);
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
