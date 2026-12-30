import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { ItemAction } from "../lib/autofill/item-actions";

// Each view owns its preview. Releasing a pointer or recycling a row must
// tear down the old preview without invoking the underlying action.
export class ActionPreviewController implements ReactiveController {
    private active?: { button: HTMLElement; clear: () => void };

    constructor(
        host: Pick<ReactiveControllerHost, "addController">,
        private readonly visible: () => boolean,
        private readonly source?: "detail"
    ) {
        host.addController(this);
    }

    hostUpdated() {
        this.check();
    }

    hostDisconnected() {
        this.clear();
    }

    start(event: PointerEvent, action?: ItemAction) {
        this.clear();
        if (event.isTrusted && event.pointerType === "mouse" && action?.highlight && this.visible())
            this.active = { button: event.currentTarget as HTMLElement, clear: action.highlight(this.source) };
    }

    clear = () => {
        this.active?.clear();
        this.active = undefined;
    };

    check() {
        if (this.active && (!this.visible() || !this.active.button.isConnected)) this.clear();
    }

    run(event: MouseEvent | KeyboardEvent, action: ItemAction) {
        event.stopPropagation();
        this.clear();
        action.run(event, this.source);
    }
}
