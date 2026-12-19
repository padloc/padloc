import { html, LitElement, ReactiveController } from "lit";
import { app } from "../globals";

export class PaneSplit implements ReactiveController {
    private _widthEm = 0;

    private _dragPercent?: number;

    private _resizeObserver = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width) {
            this._widthEm = entry.contentRect.width / parseFloat(getComputedStyle(this.host).fontSize);
            this.host.requestUpdate();
        }
    });

    constructor(
        private host: LitElement,
        private setting: "itemListWidthPercent" | "orgListWidthPercent" | "reportListWidthPercent"
    ) {
        host.addController(this);
    }

    hostConnected() {
        this._resizeObserver.observe(this.host);
    }

    hostDisconnected() {
        this._resizeObserver.disconnect();
        this._dragPercent = undefined;
    }

    private get _split() {
        // Keep both panels usable without overwriting the preferred split on smaller screens.
        const width = this._widthEm || 50;
        const min = Math.min(45, (20 / width) * 100);
        const max = Math.max(55, 100 - (22 / width) * 100);
        const preferred = this._dragPercent ?? app.settings[this.setting];
        const percent = preferred || Math.min(50, (25 / width) * 100);
        return { min, max, percent: Math.max(min, Math.min(max, percent)) };
    }

    private _startResize = (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0 || this._dragPercent !== undefined) {
            return;
        }
        event.preventDefault();
        const gutter = event.currentTarget as HTMLElement;
        gutter.focus({ preventScroll: true });
        const start = event.clientX;
        const width = this.host.clientWidth;
        const { min, max, percent } = this._split;
        gutter.setPointerCapture(event.pointerId);
        this._dragPercent = percent;

        gutter.onpointermove = (move) => {
            if (move.pointerId === event.pointerId) {
                this._dragPercent = Math.max(min, Math.min(max, percent + ((move.clientX - start) / width) * 100));
                this.host.requestUpdate();
            }
        };
        gutter.onlostpointercapture = () => {
            gutter.onpointermove = null;
            gutter.onpointerup = null;
            gutter.onlostpointercapture = null;
            this._dragPercent = undefined;
            this.host.requestUpdate();
        };
        gutter.onpointerup = (up) => {
            if (up.pointerId === event.pointerId && this._dragPercent !== undefined && this._dragPercent !== percent) {
                this._saveSplit(this._dragPercent);
            }
        };
    };

    private _saveSplit(percent: number) {
        app.setSettings({ [this.setting]: percent });
        // Reflect keyboard changes immediately while the settings write completes.
        this.host.requestUpdate();
    }

    private _resizeWithKeys = (event: KeyboardEvent) => {
        const { min, max, percent } = this._split;
        const widths: Record<string, number> = {
            ArrowLeft: Math.max(min, percent - 2),
            ArrowRight: Math.min(max, percent + 2),
            Home: min,
            End: max,
        };
        if (event.key in widths) {
            event.preventDefault();
            this._saveSplit(widths[event.key]);
        }
    };

    get width() {
        return this._split.percent;
    }

    gutter(label: string) {
        const { min, max, percent } = this._split;
        return html`
            <div
                class="gutter"
                role="separator"
                aria-orientation="vertical"
                aria-label=${label}
                aria-valuemin=${Math.round(min)}
                aria-valuemax=${Math.round(max)}
                aria-valuenow=${Math.round(percent)}
                tabindex="0"
                @pointerdown=${this._startResize}
                @keydown=${this._resizeWithKeys}
                @dblclick=${() => this._saveSplit(0)}
            ></div>
        `;
    }
}
