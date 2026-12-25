import { translate as $l } from "@padloc/locale/src/translate";
import { RichContent } from "@padloc/core/src/provisioning";
import { openExternalUrl } from "@padloc/core/src/platform";
import DOMPurify from "dompurify";
import { css, html, LitElement, render } from "lit";
import { customElement, property } from "lit/decorators.js";
import { shared, content, mixins } from "../styles";
import { icons } from "../lib/icons";
import { PlIcon } from "./icon";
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

    private _size?: ResizeObserver;
    private _theme?: MutationObserver;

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
                const button = doc.createElement("button");
                button.className = "primary click hover text-centering fill-horizontally";
                button.textContent = title;
                button.setAttribute("aria-haspopup", "dialog");
                button.addEventListener("click", async () => {
                    await showDialog(message, title);
                    if (button.isConnected) button.focus({ preventScroll: true });
                });
                details.replaceWith(button);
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
            link.removeAttribute("href");
            const activate = () => {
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
                    openExternalUrl(url.href);
                }
            };
            link.setAttribute("role", "link");
            if (!link.querySelector("button")) link.tabIndex = 0;
            link.addEventListener("click", activate);
            link.addEventListener("keydown", (event) => {
                if (event.key === "Enter" && event.target === link) activate();
            });
        }
        const styles = [
            shared.cssText,
            content.cssText,
            `.input-label { ${mixins.inputLabel.cssText} }`,
            PlIcon.styles.cssText
                .replace(/:host\(([^)]+)\)/g, "pl-icon$1")
                .replace(/:host/g, "pl-icon")
                .replace(/\bsvg\s*\{/g, "pl-icon svg {"),
            "body {display:flow-root; font-family:var(--font-family),var(--font-family-fallback, sans-serif);} a[role=link] {cursor:pointer;} a:focus-visible {outline:2px solid currentColor;}",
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
        // The frame has its own font set. Reuse app faces without allowing
        // provider CSS to fetch fonts or relaxing the frame's CSP.
        const family = getComputedStyle(this).getPropertyValue("--font-family").trim().replace(/["']/g, "");
        document.fonts.forEach((face) => {
            if (face.family.replace(/["']/g, "") !== family) return;
            // A face first used inside the frame may otherwise stay on its fallback.
            face.load().then(
                (loaded) => doc.fonts.add(loaded),
                () => undefined
            );
        });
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
