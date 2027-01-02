import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit-html/directives/keyed.js";
import "./icon";

// Presentation only. The caller decides if a favicon may be requested and
// supplies the already filtered URL. Keep app state out of the inline frame.
@customElement("pl-site-icon")
export class SiteIcon extends LitElement {
    @property() icon = "web";
    @property() favicon?: string;
    @state() private loaded?: string;

    static styles = css`
        :host {
            display: flex;
            border-radius: 0.25em;
            overflow: hidden;
        }
        img {
            width: 1.3em;
            height: 1.3em;
            filter: var(--favicon-filter, none);
        }
    `;

    render() {
        const { favicon } = this;
        const show = !!favicon && this.loaded === favicon;
        return html`
            ${show ? nothing : html`<pl-icon .icon=${this.icon}></pl-icon>`}
            ${favicon
                ? keyed(
                      favicon,
                      html`<img
                          alt=""
                          referrerpolicy="no-referrer"
                          ?hidden=${!show}
                          @load=${() => {
                              if (this.favicon === favicon) this.loaded = favicon;
                          }}
                          @error=${() => {
                              if (this.favicon === favicon) this.loaded = undefined;
                          }}
                          .src=${favicon}
                      />`
                  )
                : nothing}
        `;
    }
}
