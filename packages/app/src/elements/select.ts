import "./icon";
import { styleMap } from "lit/directives/style-map.js";
import { css, html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { shared } from "../styles";
import { fontWeightWithIcon, inputLabel, overlay } from "../styles/mixins";

@customElement("pl-select")
export class Select<T = any> extends LitElement {
    @property({ attribute: false })
    options: {
        value: T;
        label?: string | TemplateResult | (() => string | TemplateResult);
        content?: TemplateResult;
        disabled?: boolean;
        color?: string;
    }[] = [];

    @state()
    selectedIndex: number = 0;

    get value(): T | null {
        return this.options[this.selectedIndex]?.value ?? null;
    }

    set value(val: T | null) {
        this.selectedIndex = this.options.findIndex((o) => o.value === val);
    }

    @property({ type: Boolean, reflect: true })
    disabled = false;

    // Let the browser draw the menu outside a constrained iframe.
    @property({ type: Boolean, attribute: "native-picker" })
    nativePicker = false;

    @property({ reflect: true })
    label?: string;

    @property()
    accessibleLabel?: string;

    @property()
    icon?: string;

    @query("select")
    private _select: HTMLSelectElement;

    static styles = [
        shared,
        css`
            :host {
                display: flex;
                flex-direction: column;
                min-width: 0;
                padding: 0;
                --padding: 1.1em;
                --vertical-padding: var(--button-padding, 0.7em);
            }

            select,
            .fallback {
                min-width: 0;
                width: 100%;
                box-sizing: border-box;
                cursor: pointer;
                padding: var(--vertical-padding) var(--padding);
                padding-left: var(--select-padding-left, var(--padding));
                padding-right: calc(var(--padding) + 1.5em);
                background: var(--button-background);
                color: var(--button-color);
                border-width: var(--button-border-width, var(--border-width));
                border-style: var(--button-border-style, var(--border-style));
                border-color: var(--button-border-color, var(--border-color));
                border-radius: var(--button-border-radius, 2em);
                text-shadow: inherit;
                text-align: inherit;
                appearance: none;
                -webkit-appearance: none;
                ${fontWeightWithIcon(600)}
            }

            @media (hover: hover) {
                select:enabled:hover,
                select:enabled:hover + .fallback {
                    color: var(--select-hover-color, var(--accent));
                }
            }

            select:focus-visible,
            select:focus-visible + .fallback {
                outline: var(--border-width) solid var(--input-focused-border-color);
                outline-offset: 0.1em;
            }

            select:disabled:not(.overlay) {
                opacity: var(--select-disabled-opacity, 0.5);
            }

            select:disabled {
                cursor: default;
            }

            select.overlay {
                position: absolute;
                inset: 0;
                height: 100%;
                opacity: 0;
            }

            .fallback {
                pointer-events: none;
            }

            select[data-rich],
            select[data-rich]::picker(select) {
                appearance: base-select;
            }

            ${overlay("select::picker(select)")}

            select::picker(select) {
                padding: var(--spacing);
                margin-block: 0.3em;
                border-radius: var(--border-radius);
                color: var(--color-foreground);
                max-height: min(24em, 60dvh);
                max-width: calc(100vw - 2em);
                overflow: auto;
            }

            select::picker-icon {
                display: none;
            }

            .option-row,
            .option-row > .stretch {
                min-width: 0;
            }

            .option-grid {
                display: grid;
                grid-template-columns: auto minmax(0, 1fr) auto;
                align-items: center;
                gap: calc(0.5 * var(--spacing)) var(--spacing);
                min-width: 0;
            }

            .option-grid > .tag-list {
                grid-column: 2 / -1;
            }

            option {
                border-radius: var(--border-radius);
                font-weight: 400;
                color: var(--option-color, inherit);
            }

            :host([data-access]) option.popover-padded {
                padding-block: 0.55em;
            }

            option:enabled:is(:hover, :focus-visible) {
                background: color-mix(in srgb, var(--option-color, var(--accent)) 9%, transparent);
                color: var(--option-color, var(--accent));
            }

            option:checked {
                box-shadow: var(--menu-item-selected-shadow);
                background: var(--menu-item-selected-background);
                color: var(--menu-item-selected-color);
                font-weight: 600;
            }

            option.colored:checked {
                color: var(--option-color);
                background: color-mix(in srgb, currentColor 12%, transparent);
                box-shadow: inset 0 0 0 var(--border-width) color-mix(in srgb, currentColor 30%, transparent);
            }

            option:disabled {
                opacity: 0.5;
                cursor: default;
            }

            option::checkmark {
                display: none;
            }

            select button,
            selectedcontent {
                display: block;
                min-width: 0;
                width: 100%;
                text-align: start;
            }

            :host(.transparent) :is(select, .fallback) {
                background: transparent;
                border: none;
            }

            :host(.slim) {
                --padding: 0.5em;
                --vertical-padding: var(--padding);
            }

            label {
                ${inputLabel}
            }

            .control {
                display: flex;
                position: relative;
                min-width: 0;
            }

            .dropdown-icon {
                position: absolute;
                top: 0;
                bottom: 0;
                right: var(--padding);
                margin: auto;
                pointer-events: none;
            }
        `,
    ];

    render() {
        const { options, selectedIndex, label, icon } = this;

        const rich =
            !this.nativePicker &&
            CSS.supports("appearance", "base-select") &&
            CSS.supports("selector(select::picker(select))");
        // Native selectedcontent clones the option on selection, but can miss
        // updates to its contents while the selected index stays the same.
        const selected = options[selectedIndex]?.content;
        const fallback = !rich && selected;

        return html`
            ${label
                ? html`<label for="control" class="tiny"
                      >${icon ? html`<pl-icon icon=${icon} class="inline"></pl-icon>` : nothing} ${label}</label
                  >`
                : nothing}
            <div class="control">
                <select
                    id="control"
                    aria-label=${this.accessibleLabel || nothing}
                    class=${fallback ? "tap overlay" : "tap"}
                    ?data-rich=${rich}
                    ?disabled=${this.disabled}
                    @keydown=${this._onKeyDown}
                    @change=${() => this._changed()}
                >
                    ${rich
                        ? html`<button type="button">${selected ?? html`<selectedcontent></selectedcontent>`}</button>`
                        : nothing}
                    ${options.map(
                        ({ label, content, disabled, value, color }) =>
                            html`
                                <option
                                    class="popover-padded ${color ? "colored" : ""}"
                                    style=${styleMap({ "--option-color": color })}
                                    ?disabled=${disabled}
                                >
                                    ${rich && content
                                        ? content
                                        : typeof label === "function"
                                        ? label()
                                        : label ?? value}
                                </option>
                            `
                    )}
                </select>
                ${fallback ? html`<div class="fallback" aria-hidden="true">${fallback}</div>` : nothing}

                <pl-icon icon="dropdown" class="dropdown-icon"></pl-icon>
            </div>
        `;
    }

    updated() {
        // Lit inserts the option nodes after binding the select's properties.
        if (this._select.selectedIndex !== this.selectedIndex) {
            this._select.selectedIndex = this.selectedIndex;
        }
    }

    private _onKeyDown(event: KeyboardEvent) {
        // Let the picker consume Escape before the app dismisses its parent dialog.
        if (event.key === "Escape" && CSS.supports("selector(:open)") && this._select.matches(":open")) {
            event.stopPropagation();
        }
    }

    private _changed() {
        this.selectedIndex = this._select.selectedIndex;
        this.dispatchEvent(new CustomEvent("change", { bubbles: true, composed: true }));
    }
}
