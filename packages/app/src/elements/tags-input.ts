import { Tag } from "@padloc/core/src/item";
import { $l } from "@padloc/locale/src/translate";
import { css, customElement, html, LitElement, property, query } from "lit-element";
import { app, router } from "../globals";
import { overlay } from "../styles/mixins";
import { shared } from "../styles";

@customElement("pl-tags-input")
export class TagsInput extends LitElement {
    @property({ attribute: false })
    tags: Tag[] = [];

    @property({ type: Boolean, reflect: true })
    readonly = false;

    @property({ type: Boolean })
    disabled = false;

    focus() {
        if (this.disabled) return;
        if (this.readonly) {
            this.dispatchEvent(new CustomEvent("edit-tags"));
            return;
        }
        this.classList.add("focused");
        this._input.focus();
    }

    @query("input")
    private _input: HTMLInputElement;

    private _keydown(e: KeyboardEvent) {
        if (e.key === "Enter") {
            this._addTag(this._input.value);
        }
    }

    private async _addTag(tag: Tag) {
        if (!tag || this.tags.some((t) => t === tag)) {
            return;
        }
        this.tags.push(tag);
        this._input.value = "";
        this.requestUpdate();
        await this.updateComplete;
        this._input.focus();
    }

    private _tagClicked(tag: Tag) {
        if (this.readonly) {
            router.go("items", { tag });
        } else {
            this.tags = this.tags.filter((t) => t !== tag);
        }
    }

    private _blur() {
        this.classList.remove("focused");
        this._input.value = "";
        this.requestUpdate();
    }

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                flex-direction: row;
                align-items: center;
                gap: 0.3em;
                flex-wrap: wrap;
                border: solid 1px transparent;
                border-radius: 0.5em;
                position: relative;
                z-index: 1;
                overflow: visible;
                padding: 0.3em;
            }

            input {
                padding: 0.15em;
                border: none;
                background: none;
                width: 100%;
            }

            :host(.focused) {
                border-color: var(--input-focused-border-color);
            }

            :host(:not(.focused)) .add-tag,
            :host(.focused) button {
                display: none;
            }

            ${overlay(".popover-menu")}

            .results {
                position: absolute;
                width: 100%;
                border-radius: var(--border-radius);
                margin-top: var(--spacing);
                box-sizing: border-box;
                transition: pointer-events 0.5s;
                max-width: 15em;
                overflow: hidden;
            }

            .add-tag {
                overflow: visible;
                position: relative;
            }

            :host([readonly]) .remove-icon,
            .tag:not(:hover) > .remove-icon {
                display: none;
            }
        `,
    ];

    render() {
        const existingTags = app.tags;
        const value = this._input?.value || "";
        const results = existingTags.filter(
            ({ name, unlisted }) =>
                (value || !unlisted) &&
                !this.tags.includes(name) &&
                name !== value &&
                name.toLowerCase().startsWith(value.toLocaleLowerCase())
        );
        if (value) {
            results.push({ name: value, count: 0 });
        }

        return html`
            ${this.tags.map((tag) => {
                const { color } = app.getTagInfo(tag);
                return html`<div
                    class="small tag click hover ${color ? "colored" : ""}"
                    @click=${() => this._tagClicked(tag)}
                    style="--tag-color: ${color || "initial"}"
                >
                    <pl-icon icon="tag" class="inline"></pl-icon>
                    ${tag}
                    <pl-icon icon="cancel" class="inline small remove-icon"></pl-icon>
                </div>`;
            })}

            <button
                type="button"
                class="small tag click hover"
                aria-label=${$l("Add Tag")}
                ?hidden=${this.disabled}
                @click=${() => this.focus()}
            >
                <pl-icon class="inline" icon="add"></pl-icon>
                ${this.tags.length ? "" : $l("Add Tag")}
            </button>
            <div class="add-tag">
                <div class="small center-aligning horizontal layout">
                    <pl-icon class="subtle" icon="add"></pl-icon>

                    <input
                        class="stretch"
                        placeholder=${$l("Add Tag...")}
                        @blur=${this._blur}
                        @keydown=${this._keydown}
                        @input=${() => this.requestUpdate()}
                        ?readonly=${this.readonly}
                    />
                </div>

                <pl-list class="small results popover-menu" @mousedown=${(event: MouseEvent) => event.preventDefault()}>
                    ${results.length
                        ? results.map(
                              ({ name, count, color }) => html`
                                  <div
                                      class="padded center-aligning horizontal layout list-item click hover"
                                      @click=${() => this._addTag(name)}
                                      style="color: ${color || ""}"
                                  >
                                      <pl-icon icon="tag"></pl-icon>
                                      <div class="stretch">${name}</div>
                                      <div class="small subtle">
                                          ${count || html`<pl-icon class="inline" icon="add"></pl-icon>`}
                                      </div>
                                  </div>
                              `
                          )
                        : html` <div class="padded subtle">${$l("Type tag name...")}</div> `}
                </pl-list>
            </div>
        `;
    }
}
