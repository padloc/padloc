import { openExternalUrl } from "@padloc/core/src/platform";
import DOMPurify from "dompurify";
import { html, LitElement, render } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { markdownToLitTemplate } from "../lib/markdown";
import { content, shared } from "../styles";
import { orgTabStyles, pillGroup } from "./pill-group";
import "./icon";

@customElement("pl-rich-content")
export class RichContent extends LitElement {
    @property()
    content = "";

    @property()
    type: "plain" | "markdown" | "html" = "markdown";

    @property({ type: Boolean })
    sanitize = true;

    static styles = [shared, content, orgTabStyles];

    updated() {
        this.toggleAttribute(
            "has-plan-picker",
            this.type === "html" && !!this.renderRoot.querySelector(".plan-picker")
        );
        if (this.type === "html") {
            for (const tabs of [...this.renderRoot.querySelectorAll<HTMLElement>(".plan-list > .billing-tabs")]) {
                const inputs = [...tabs.querySelectorAll<HTMLInputElement>('input[name="billing-interval"]')];
                const selected = inputs.find((input) => input.checked);
                if (!selected) continue;

                // The server provides native controls for clients without the app's pill group.
                const options = inputs.map((input) => ({
                    id: input.value,
                    name: input.labels?.[0]?.textContent?.trim() || input.value,
                }));
                const list = tabs.closest<HTMLElement>(".plan-list")!;
                const label = tabs.getAttribute("aria-label") || "Billing frequency";
                tabs.removeAttribute("role");
                tabs.removeAttribute("aria-label");
                tabs.replaceChildren();
                const select = (value: string) => {
                    list.dataset.interval = value;
                    render(pillGroup({ label, options, selected: value, onSelect: select, className: "small" }), tabs);
                };
                select(selected.value);
            }
        }

        for (const anchor of [...this.renderRoot.querySelectorAll("a[href]")] as HTMLAnchorElement[]) {
            anchor.addEventListener("click", (e) => {
                e.preventDefault();
                if (anchor.getAttribute("href")?.startsWith("#")) {
                    const el = this.renderRoot.querySelector(anchor.getAttribute("href")!);
                    el?.scrollIntoView();
                } else {
                    openExternalUrl(anchor.href);
                }
            });
        }
    }

    render() {
        switch (this.type) {
            case "markdown":
                return markdownToLitTemplate(this.content, this.sanitize);
            case "html":
                const content = this.sanitize
                    ? DOMPurify.sanitize(this.content, { ADD_TAGS: ["pl-icon"], ADD_ATTR: ["icon"] })
                    : this.content;
                return html`${unsafeHTML(content)}`;
            default:
                return html`${this.content}`;
        }
    }
}
