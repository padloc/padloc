import { openExternalUrl } from "@padloc/core/src/platform";
import { translate as $l } from "@padloc/locale/src/translate";
import { customElement } from "lit/decorators.js";
import { AlertDialog } from "./alert-dialog";

// A plan picker can already be using the shared alert dialog.
@customElement("pl-open-link-dialog")
export class OpenLinkDialog extends AlertDialog {
    private _url?: URL;

    constructor() {
        super();
        this.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                this.dismiss();
            }
        });
    }

    async confirmOpen(url: URL, trigger: HTMLElement) {
        if (this.open) return;
        this._url = url;
        const closed = this.show({
            title: $l("Couldn’t Open Link"),
            message: $l("Your browser blocked a pop-up. Open {0} in a new tab?", url.host),
            options: [$l("Open"), $l("Cancel")],
            cancelIndex: 1,
            icon: "share",
            zIndex: 30,
        });
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLElement>("pl-button")?.focus();
        await closed;
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }

    done(choice = -1) {
        // Retry synchronously in the button click, before returning to the async caller.
        if (choice === 0 && this._url && openExternalUrl(this._url.href) === false) {
            this.message = $l("Allow pop-ups for this site in your browser, then try again.");
            this.options = [$l("Try Again"), $l("Cancel")];
            return;
        }
        this._url = undefined;
        super.done(choice);
    }
}
