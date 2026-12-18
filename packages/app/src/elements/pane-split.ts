import { html, LitElement, ReactiveController } from "lit";
import { app } from "../globals";

export class PaneSplit implements ReactiveController {
    private _width = 0;
    private _widthEm = 0;

    private _dragValue?: number;

    private _resizeObserver = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width) {
            this._width = entry.contentRect.width;
            this._widthEm = this._width / parseFloat(getComputedStyle(this.host).fontSize);
            this.host.requestUpdate();
        }
    });

    constructor(
        private host: LitElement,
        private setting: "itemListWidthPercent" | "orgListWidthPercent" | "menuWidth",
        private container: () => HTMLElement = () => host
    ) {
        host.addController(this);
    }

    hostConnected() {
        this.host.updateComplete.then(() => {
            if (this.host.isConnected) this._resizeObserver.observe(this.container());
        });
    }

    hostDisconnected() {
        this._resizeObserver.disconnect();
        this._dragValue = undefined;
    }

    private get _split() {
        // Keep both panels usable without overwriting the preferred split on smaller screens.
        const preferred = this._dragValue ?? app.settings[this.setting];
        if (this.setting === "menuWidth") {
            const min = 250;
            const max = Math.max(min, Math.floor(this._width * 0.35));
            return { min, max, value: Math.max(min, Math.min(max, preferred || min)) };
        }

        const width = this._widthEm || 50;
        const min = Math.min(45, (20 / width) * 100);
        const max = Math.max(55, 100 - (22 / width) * 100);

        const value = preferred || Math.min(50, (25 / width) * 100);
        return { min, max, value: Math.max(min, Math.min(max, value)) };
    }

    private _startResize = (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0 || this._dragValue !== undefined) {
            return;
        }
        event.preventDefault();
        const gutter = event.currentTarget as HTMLElement;
        gutter.focus({ preventScroll: true });
        const start = event.clientX;
        const unitsPerPixel = this.setting === "menuWidth" ? 1 : 100 / this.container().clientWidth;
        const { min, max, value } = this._split;
        gutter.setPointerCapture(event.pointerId);
        this._dragValue = value;

        gutter.onpointermove = (move) => {
            if (move.pointerId === event.pointerId) {
                this._dragValue = Math.max(min, Math.min(max, value + (move.clientX - start) * unitsPerPixel));
                this.host.requestUpdate();
            }
        };
        gutter.onlostpointercapture = () => {
            gutter.onpointermove = null;
            gutter.onpointerup = null;
            gutter.onlostpointercapture = null;
            this._dragValue = undefined;
            this.host.requestUpdate();
        };
        gutter.onpointerup = (up) => {
            if (up.pointerId === event.pointerId && this._dragValue !== undefined && this._dragValue !== value) {
                this._saveSplit(this._dragValue);
            }
        };
    };

    private _saveSplit(value: number) {
        app.setSettings({ [this.setting]: value });
        // Reflect keyboard changes immediately while the settings write completes.
        this.host.requestUpdate();
    }

    private _resizeWithKeys = (event: KeyboardEvent) => {
        const { min, max, value } = this._split;
        const step = this.setting === "menuWidth" ? 10 : 2;
        const widths: Record<string, number> = {
            ArrowLeft: Math.max(min, value - step),
            ArrowRight: Math.min(max, value + step),
            Home: min,
            End: max,
        };
        if (event.key in widths) {
            event.preventDefault();
            this._saveSplit(widths[event.key]);
        }
    };

    get width() {
        return this._split.value;
    }

    gutter(label: string) {
        const { min, max, value } = this._split;
        return html`
            <div
                class="gutter"
                role="separator"
                aria-orientation="vertical"
                aria-label=${label}
                aria-valuemin=${Math.round(min)}
                aria-valuemax=${Math.round(max)}
                aria-valuenow=${Math.round(value)}
                tabindex="0"
                @pointerdown=${this._startResize}
                @keydown=${this._resizeWithKeys}
                @dblclick=${() => this._saveSplit(this.setting === "menuWidth" ? min : 0)}
            ></div>
        `;
    }
}
