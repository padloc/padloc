import { translate as $l } from "@padloc/locale/src/translate";
import { html, css, TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { Dialog } from "./dialog";
import "./button";
import "./icon";

export type AlertType = "info" | "warning" | "destructive" | "choice" | "question" | "success";

export interface AlertOptions {
    message?: string | TemplateResult;
    title?: string;
    options?: (string | TemplateResult)[];
    cancelIndex?: number;
    type?: AlertType;
    icon?: string | null;
    preventDismiss?: boolean;
    vertical?: boolean;
    preventAutoClose?: boolean;
    maxWidth?: string;
    width?: string;
    hideOnDocumentVisibilityChange?: boolean;
    zIndex?: number;
    doneHandler?: (choice: number) => void;
}

@customElement("pl-alert-dialog")
export class AlertDialog extends Dialog<AlertOptions, number> {
    @property()
    dialogTitle: string = "";
    @property()
    message: string | TemplateResult = "";
    @property({ reflect: true, attribute: "type" })
    type: AlertType = "info";
    @property()
    icon: string | null = null;
    @property({ attribute: false })
    options: (string | TemplateResult)[] = [];
    @property({ attribute: false })
    cancelIndex?: number;
    @property({ type: Boolean, reflect: true })
    vertical: boolean = false;
    @property()
    maxWidth?: string;
    @property()
    width?: string;
    @property()
    doneHandler?: (choice: number) => void;

    static styles = [
        ...Dialog.styles,
        css`
            :host {
                --pl-dialog-max-width: 20em;
            }

            .dialog-body .horizontally-margined:has(pl-provisioning-content) {
                margin-inline: 0;
            }
        `,
    ];

    renderContent() {
        const { message, dialogTitle, options, icon, vertical } = this;

        return html`
            ${this.renderHeader(dialogTitle, icon || "info-round")}
            <div class="dialog-body" ?hidden=${!message}>
                <div class="padded">
                    ${message
                        ? html`
                              <div class="horizontally-margined horizontal layout">
                                  <div class="stretch fit-horizontally">
                                      <div style="word-break: break-word;">${message}</div>
                                  </div>
                              </div>
                          `
                        : ""}
                </div>
            </div>
            <footer
                class="dialog-actions ${vertical || options.length > 2
                    ? "vertical"
                    : "horizontal stretching"} spacing layout"
            >
                ${options.map(
                    (o: any, i: number) =>
                        html`
                            <pl-button class="${this._buttonClass(i)}" @click=${() => this.done(i)}> ${o} </pl-button>
                        `
                )}
            </footer>
        `;
    }

    done(i: number = -1) {
        this.doneHandler?.(i);
        super.done(i);
    }

    async show({
        message = "",
        title = "",
        options = [$l("OK")],
        cancelIndex,
        type = "info",
        preventDismiss = false,
        vertical = false,
        icon,
        preventAutoClose,
        maxWidth,
        width,
        hideOnDocumentVisibilityChange = false,
        zIndex = 10,
        doneHandler = undefined,
    }: AlertOptions = {}): Promise<number> {
        this.message = message;
        this.dialogTitle = title?.trim() || this._defaultTitle(type);
        this.type = type;
        this.preventDismiss = preventDismiss;
        this.options = options;
        this.cancelIndex = cancelIndex;
        this.vertical = vertical;
        this.icon = type === "success" || icon === undefined ? this._icon(type) : icon;
        if (typeof preventAutoClose !== "undefined") {
            this.preventAutoClose = preventAutoClose;
        }
        this.maxWidth = maxWidth;
        this.width = width;
        this.doneHandler = doneHandler;

        const promise = super.show();

        await this.updateComplete;

        this.style.zIndex = zIndex.toString();
        this._inner.style.setProperty("--pl-dialog-max-width", maxWidth || "inherit");
        this._inner.style.setProperty("--pl-dialog-width", width || "inherit");

        if (hideOnDocumentVisibilityChange) {
            document.addEventListener("visibilitychange", () => this.done(), { once: true });
        }

        return promise;
    }

    private _defaultTitle(type: AlertType) {
        switch (type) {
            case "success":
                return $l("Success");
            case "warning":
                return $l("Something Went Wrong");
            case "question":
            case "destructive":
                return $l("Confirm");
            default:
                return process.env.PL_APP_NAME || "Padloc";
        }
    }

    private _icon(type: AlertType) {
        switch (type) {
            case "info":
                return "info-round";
            case "warning":
                return "error";
            case "success":
                return "check";
            case "question":
            case "choice":
            case "destructive":
                return "question";
            default:
                return "";
        }
    }

    private _buttonClass(i: number) {
        if (i === this.cancelIndex) {
            return "transparent";
        }
        if (i === 0) {
            return this.type === "destructive" ? "negative" : this.type !== "choice" ? "primary" : "";
        } else {
            return "";
        }
    }
}
