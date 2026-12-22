import { css, html, nothing } from "lit";

export const pillStyles = css`
    .pill-group {
        width: fit-content;
        max-width: 100%;
        box-sizing: border-box;
        overflow-x: auto;
        gap: 0.2em;
        padding: 0.25em;
        border: 1px solid var(--border-color);
        border-radius: 2em;
        background: var(--tab-list-background);
    }

    .pill-group > button {
        display: flex;
        align-items: center;
        gap: var(--spacing);
        flex: none;
        white-space: nowrap;
        max-width: 100%;
        padding: 0.5em 1.1em;
        border: none;
        border-radius: 2em;
        font: inherit;
        cursor: pointer;
        color: var(--tab-color);
        background: transparent;
    }

    @media (hover: hover) {
        .pill-group > button:hover {
            color: var(--accent);
        }
    }

    .pill-group > button:is([aria-selected="true"], [aria-checked="true"]) {
        background: var(--tab-selected-background);
        color: var(--tab-selected-color);
        outline: 1px solid var(--tab-selected-border);
        font-weight: var(--font-weight-semibold);
    }

    .pill-group > button:focus-visible {
        outline: 1px solid var(--color-highlight);
        outline-offset: -1px;
    }
`;

export const orgTabStyles = [
    pillStyles,
    css`
        .pill-group {
            width: 100%;
        }
        .pill-group.horizontal.layout > button {
            flex: 1 0 auto;
            justify-content: center;
            padding-inline: 0.65em;
        }
    `,
];

function onKeydown(event: KeyboardEvent) {
    const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll("button"));
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    const next = new Map([
        ["ArrowLeft", (index + tabs.length - 1) % tabs.length],
        ["ArrowRight", (index + 1) % tabs.length],
        ["ArrowUp", (index + tabs.length - 1) % tabs.length],
        ["ArrowDown", (index + 1) % tabs.length],
        ["Home", 0],
        ["End", tabs.length - 1],
    ]).get(event.key);
    if (next !== undefined) {
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
    }
}

export function pillGroup<T extends string | null>({
    label,
    options,
    selected,
    onSelect,
    panel,
    className = "",
}: {
    label: string;
    options: { id: T; name: string; icon?: string; count?: number }[];
    selected: T;
    onSelect: (id: T) => void;
    panel?: string;
    className?: string;
}) {
    return html`
        <div
            class="pill-group horizontal layout hide-scrollbar ${className}"
            role=${panel ? "tablist" : "radiogroup"}
            aria-label=${label}
            @keydown=${onKeydown}
        >
            ${options.map(
                ({ id, name, icon, count }) => html`
                    <button
                        type="button"
                        role=${panel ? "tab" : "radio"}
                        aria-selected=${panel ? selected === id : nothing}
                        aria-checked=${panel ? nothing : selected === id}
                        aria-controls=${panel ?? nothing}
                        tabindex=${selected === id ? 0 : -1}
                        @click=${(event: MouseEvent) => {
                            onSelect(id);
                            (event.currentTarget as HTMLElement).scrollIntoView({
                                block: "nearest",
                                inline: "nearest",
                            });
                        }}
                    >
                        ${icon ? html`<pl-icon icon=${icon}></pl-icon>` : nothing}
                        <span class="ellipsis">${name}</span>
                        ${count === undefined ? nothing : html`<span class="small subtle">${count}</span>`}
                    </button>
                `
            )}
        </div>
    `;
}
