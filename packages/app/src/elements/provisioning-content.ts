import { translate as $l } from "@padloc/locale/src/translate";
import { RichContent } from "@padloc/core/src/provisioning";
import { openExternalUrl } from "@padloc/core/src/platform";
import DOMPurify from "dompurify";
import { css, html, LitElement, render } from "lit";
import { customElement, property } from "lit/decorators.js";
import { shared, content, mixins } from "../styles";
import { icons } from "../lib/icons";
import { PlIcon } from "./icon";
import { singleton } from "../lib/singleton";
import type { OpenLinkDialog } from "./open-link-dialog";
import "./open-link-dialog";
import "./rich-content";

type ShowDialog = (message: RichContent, title: string) => Promise<void>;

export function renderProvisioningContent(message: RichContent | string, showDialog?: ShowDialog) {
    if (typeof message === "string") message = { type: "markdown", content: message };
    if (message.type === "html" && typeof message.styles === "string") {
        return html`<pl-provisioning-content .message=${message} .showDialog=${showDialog}></pl-provisioning-content>`;
    }
    return html`<pl-rich-content .content=${message.content} .type=${message.type}></pl-rich-content>`;
}

// Only this fixed shell is parsed as srcdoc. Never grant allow-scripts alongside
// allow-same-origin: the parent handles sizing and links without a script bridge.
const shell = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<body></body>`;

// WebKit can suppress even parent-installed click and key listeners inside a
// scriptless sandbox. Native summary activation works for pointer and keyboard.
// Observe only disclosures we create, never provider-supplied open attributes.
function createAction(doc: Document, role: "button" | "link", activate: () => void) {
    const details = doc.createElement("details");
    details.className = "provisioning-action";
    const summary = doc.createElement("summary");
    summary.setAttribute("role", role);
    details.append(summary);
    new MutationObserver(() => {
        if (!details.open || !details.isConnected) return;
        details.open = false;
        activate();
    }).observe(details, { attributes: true, attributeFilter: ["open"] });
    return { details, summary };
}

// CSS-connected FontFaces cannot be added to another document's font set.
// Load independent faces in the parent, where only the app's font URLs are allowed.
function installThemeFonts(doc: Document, family: string) {
    const unquote = (name: string) => name.trim().replace(/["']/g, "");
    // The app bundles the theme into inline stylesheets.
    for (const sheet of document.styleSheets) {
        if (sheet.href) continue;
        for (const rule of sheet.cssRules) {
            if (rule instanceof CSSFontFaceRule && unquote(rule.style.fontFamily) === unquote(family)) {
                void installFont(doc, rule.style);
            }
        }
    }
}

async function installFont(doc: Document, style: CSSStyleDeclaration) {
    try {
        const face = new FontFace(style.fontFamily, style.getPropertyValue("src"), {
            weight: style.fontWeight,
            style: style.fontStyle,
        });
        doc.fonts.add(await face.load());
    } catch {
        // Keep the theme's fallback font if a bundled face is unavailable.
    }
}

@customElement("pl-provisioning-content")
export class ProvisioningContent extends LitElement {
    @property({ attribute: false }) message: RichContent;

    @property({ attribute: false }) showDialog?: ShowDialog;

    static styles = css`
        :host {
            display: block;
            min-width: 0;
        }
        iframe {
            display: block;
            width: 100%;
            border: 0;
        }
    `;

    @singleton("pl-open-link-dialog")
    private _openLinkDialog: OpenLinkDialog;

    private _size?: ResizeObserver;
    private _theme?: MutationObserver;
    private _fontDocument?: Document;

    disconnectedCallback() {
        super.disconnectedCallback();
        this._size?.disconnect();
        this._theme?.disconnect();
    }

    render() {
        return html`<iframe
            title=${$l("Account information")}
            sandbox="allow-same-origin"
            referrerpolicy="no-referrer"
            srcdoc=${shell}
            @load=${this._populate}
        ></iframe>`;
    }

    updated() {
        this._populate();
    }

    private _populate() {
        const frame = this.renderRoot.querySelector("iframe")!;
        const doc = frame.contentDocument;
        if (!this.isConnected || doc?.URL !== "about:srcdoc" || !doc.body || !this.message) return;
        this._size?.disconnect();
        this._theme?.disconnect();

        const clean = DOMPurify(doc.defaultView!).sanitize(this.message.content, {
            RETURN_DOM_FRAGMENT: true,
            ALLOWED_TAGS: [
                "a",
                "button",
                "details",
                "div",
                "h1",
                "h2",
                "h3",
                "input",
                "label",
                "li",
                "ol",
                "p",
                "span",
                "strong",
                "summary",
                "ul",
                "wbr",
                "br",
                "em",
                "pl-icon",
            ],
            ALLOWED_ATTR: ["class", "icon", "href", "id", "role", "name", "type", "value", "checked", "open"],
            ALLOW_DATA_ATTR: true,
        });
        if (!clean) {
            doc.body.replaceChildren();
            return;
        }
        const fragment = doc.importNode(clean, true);
        // Keep native disclosure as a fallback outside pages that support dialogs.
        const showDialog = this.showDialog;
        if (showDialog) {
            for (const details of fragment.querySelectorAll("details[data-dialog]")) {
                const summary = details.querySelector(":scope > summary");
                const title = summary?.textContent?.trim();
                if (!summary || !title) continue;
                summary.remove();
                const message: RichContent = { type: "html", content: details.innerHTML, styles: this.message.styles };
                const action = createAction(doc, "button", async () => {
                    await showDialog(message, title);
                    if (action.summary.isConnected) action.summary.focus({ preventScroll: true });
                });
                action.summary.className = "action-button primary click hover text-centering fill-horizontally";
                action.summary.textContent = title;
                action.summary.setAttribute("aria-haspopup", "dialog");
                details.replaceWith(action.details);
            }
        }
        for (const input of fragment.querySelectorAll("input")) {
            if (input.type !== "radio") input.remove();
        }
        for (const icon of fragment.querySelectorAll("pl-icon")) {
            const name = icon.getAttribute("icon") || "";
            const artwork = Object.prototype.hasOwnProperty.call(icons, name) ? icons[name] : icons.custom;
            render(html`<svg viewBox="0 0 24 24" aria-hidden="true">${artwork}</svg>`, icon as HTMLElement, {
                creationScope: doc,
            });
        }
        for (const link of fragment.querySelectorAll("a")) {
            const href = link.getAttribute("href") || "";
            // Keep destinations outside the styled DOM, including signed URLs.
            const button = link.querySelector(":scope > button:only-child");
            const { details, summary } = createAction(doc, button ? "button" : "link", () => {
                if (href.startsWith("#")) {
                    doc.getElementById(href.slice(1))?.scrollIntoView();
                    return;
                }
                let url: URL;
                try {
                    url = new URL(href);
                } catch {
                    return;
                }
                if (url.username || url.password) return;
                if (
                    url.protocol === "https:" ||
                    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
                ) {
                    if (openExternalUrl(url.href) === false) {
                        this._openLinkDialog.confirmOpen(url, summary);
                    }
                }
            });
            const label = button || link;
            summary.className = label.className;
            if (button) summary.classList.add("action-button", "click", "hover");
            if (link.id) summary.id = link.id;
            summary.append(...label.childNodes);
            link.replaceWith(details);
        }
        const styles = [
            shared.cssText,
            content.cssText,
            `.input-label { ${mixins.inputLabel.cssText} }`,
            PlIcon.styles.cssText
                .replace(/:host\(([^)]+)\)/g, "pl-icon$1")
                .replace(/:host/g, "pl-icon")
                .replace(/\bsvg\s*\{/g, "pl-icon svg {"),
            `body { display: flow-root; font-family: var(--font-family), var(--font-family-fallback, sans-serif); }
            .provisioning-action:has(> summary[role=link]) { display: contents; }
            .provisioning-action::details-content { display: none; }
            .provisioning-action > summary { cursor: pointer; list-style: none; }
            .provisioning-action > summary::-webkit-details-marker { display: none; }
            .provisioning-action > summary:focus-visible { outline: 2px solid currentColor; }
            :where(.provisioning-action > summary[role=link]) { display: inline; }
            :where(.provisioning-action > summary[role=link]:not(.plain, .unstyled)) { text-decoration: underline; }
            .provisioning-action > summary.action-button { display: block; }`,
            this.message.styles,
        ].map((text) => {
            const style = doc.createElement("style");
            style.textContent = text || "";
            return style;
        });
        doc.body.replaceChildren(...styles, fragment);
        // Sanitized radios can retain the checked attribute but lose their live state.
        for (const radio of doc.body.querySelectorAll("input")) {
            radio.checked = radio.defaultChecked;
        }
        if (this._fontDocument !== doc) {
            this._fontDocument = doc;
            installThemeFonts(doc, getComputedStyle(this).getPropertyValue("--font-family"));
        }
        const theme = () => {
            const computed = getComputedStyle(this);
            doc.body.removeAttribute("style");
            doc.documentElement.style.fontSize = getComputedStyle(document.documentElement).fontSize;
            doc.body.style.fontSize = computed.fontSize;
            doc.body.style.color = computed.color;
            doc.body.classList.toggle("theme-dark", document.body.classList.contains("theme-dark"));
            for (const key of computed) {
                if (key.startsWith("--") && !computed.getPropertyValue(key).includes("url("))
                    doc.body.style.setProperty(key, computed.getPropertyValue(key));
            }
        };
        theme();
        this._theme = new MutationObserver(theme);
        this._theme.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
        this._size = new ResizeObserver(() => {
            frame.style.height = Math.min(10000, Math.ceil(doc.body.getBoundingClientRect().height)) + "px";
        });
        this._size.observe(doc.body);
    }
}
