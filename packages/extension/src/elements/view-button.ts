import { html, nothing } from "lit";
import { translate as $l } from "@padloc/locale/src/translate";
import "@padloc/app/src/elements/button";
import "@padloc/app/src/elements/icon";
import { extensionView, isSidebar } from "../globals";

export function viewButton(wide = false) {
    const view = extensionView;
    if (!view || location.search || (wide && !isSidebar)) return nothing;
    const label = isSidebar ? $l("Open in popup") : $l("Open in sidebar");
    const open = async (e: MouseEvent) => {
        if (!e.isTrusted) return;
        const button = e.currentTarget as HTMLElement;
        try {
            await view.open(isSidebar ? "popup" : "sidebar");
        } catch {
            button.title = $l("Retry");
            button.focus();
        }
    };
    if (wide)
        return html`<pl-button
            class="menu-footer-button menu-footer-action round wide-only"
            title=${label}
            .label=${label}
            @click=${open}
        >
            <pl-icon icon="popup" class="menu-footer-button-icon"></pl-icon>
        </pl-button>`;
    return html`<button type="button" title=${label} aria-label=${label} @click=${open}>
        <pl-icon icon=${isSidebar ? "popup" : "sidebar"}></pl-icon>
    </button>`;
}
