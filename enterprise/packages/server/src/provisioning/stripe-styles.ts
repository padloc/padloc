const billingTabs = /* css */ `
    @supports selector(:has(:checked)) {
        .billing-tabs {
            display: flex;
            gap: 0.2em;
            padding: 0.25em;
            margin-bottom: var(--spacing);
            border: 1px solid var(--border-color);
            border-radius: 2em;
            background: var(--tab-list-background);
            font-size: var(--font-size-small);
        }
        .billing-tabs label {
            flex: 1;
            position: relative;
            text-align: center;
            padding: 0.5em 0.65em;
            border-radius: 2em;
            color: var(--tab-color);
            cursor: pointer;
        }
        .billing-tabs input {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            margin: 0;
            opacity: 0;
            cursor: pointer;
        }
        .billing-tabs label:has(:checked) {
            background: var(--tab-selected-background);
            color: var(--tab-selected-color);
            outline: 1px solid var(--tab-selected-border);
            font-weight: var(--font-weight-semibold);
        }
        .billing-tabs label:has(:focus-visible) {
            outline: 1px solid var(--color-highlight);
            outline-offset: -1px;
        }
        .plan-list:has(> .billing-tabs input[value="year"]:checked) .billing-month,
        .plan-list:has(> .billing-tabs input[value="month"]:checked) .billing-year {
            display: none;
        }
    }
`;

const planButtons = /* css */ `
    button.negative,
    summary.action-button.negative {
        background: var(--button-negative-background, var(--button-background));
        color: var(--button-negative-color, var(--color-negative));
        border-color: var(--button-negative-border-color, currentColor);
        font-weight: var(--button-negative-font-weight, var(--font-weight-semibold));
    }

    .change-plan > summary {
        list-style: none;
    }
    .change-plan > summary::-webkit-details-marker {
        display: none;
    }
    .change-plan > summary,
    .plan-action {
        padding: var(--button-padding, 0.7em);
        border: var(--button-border-width) var(--button-border-style) var(--button-border-color);
        border-radius: var(--button-border-radius, 0.5em);
        box-shadow: var(--button-shadow);
        background: var(--button-primary-background, var(--button-background));
        color: var(--button-primary-color, var(--button-color));
        cursor: pointer;
    }
`;

const planAlignment = /* css */ `
    .plan-row {
        --plan-icon-width: 1.95rem;
        --plan-heading-height: 1.65rem;
        --plan-icon-gap: 0.75rem;
    }
    .plan-row > summary > pl-icon:first-child {
        width: var(--plan-icon-width);
        height: var(--plan-heading-height);
        --spacing: var(--plan-icon-gap);
    }
    .plan-body > ul {
        margin-inline-start: calc(var(--plan-icon-width) + var(--plan-icon-gap) - 1.3em - var(--spacing));
    }
`;

// Older clients render only the HTML in a rich-content shadow root.
// Keep this fallback static and scoped to the picker. New clients strip style tags.
export const legacyPlanStyles = /* css */ `
    .plan-list {
        margin-top: var(--spacing);
        --tab-list-background: var(--button-background);
        --tab-color: var(--color-foreground);
        --tab-selected-background: var(--button-primary-background);
        --tab-selected-color: var(--button-primary-color);
        --tab-selected-border: transparent;
    }
    ${billingTabs}
    ${planAlignment}
    .plan-list .plan-row { padding: calc(1.5 * var(--spacing)) var(--spacing); }
    .plan-list .plan-row + .plan-row { border-top: 1px solid var(--border-color); }
    .plan-list .plan-row > summary { cursor: pointer; }
    .plan-list .plan-row[open] .plan-chevron { transform: rotate(180deg); }
    .plan-list .plan-price { text-align: right; max-width: 5em; }
    .plan-list .plan-line { display: block; }
    .plan-list .plan-body { margin-top: var(--spacing); }
    ${planButtons}
    .change-plan > summary {
        display: block;
        position: relative;
        font-weight: var(--button-primary-font-weight);
    }
    .change-plan > summary > pl-icon {
        position: absolute;
        right: var(--button-padding);
        top: 50%;
        transform: translateY(-50%);
    }
    .change-plan[open] > summary > pl-icon {
        transform: translateY(-50%) rotate(180deg);
    }
    .plan-list a.plan-action {
        display: block;
        margin-top: var(--spacing);
        text-align: center;
    }
`;

// Sent separately from HTML so clients can install it only inside a sandbox.
export const stripeStyles = /* css */ `
    body {
        --plan-teal: #116e71;
        --plan-orange: #b44418;
        --plan-purple: #79528e;
        --plan-blue: #3867d6;
    }
    body.theme-dark {
        --plan-teal: #81dcd3;
        --plan-orange: var(--accent);
        --plan-purple: #d9b3f6;
        --plan-blue: #9abaff;
    }
    .plan-picker {
        text-align: left;
    }
    .plan-picker > p {
        text-align: center;
        padding: var(--spacing) calc(2 * var(--spacing));
    }
    .plan-list {
        --box-border-width: 0;
        container-type: inline-size;
    }
    ${billingTabs}
    ${planAlignment}
    .plan-row {
        --color-highlight: var(--plan-teal);
    }
    .plan-row[data-tier="business"] {
        --color-highlight: var(--plan-blue);
    }
    .plan-row[data-tier="premium"] {
        --color-highlight: var(--plan-orange);
    }
    .plan-row[data-tier="family"] {
        --color-highlight: var(--plan-purple);
    }
    .plan-heading {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.25em 0.5em;
    }
    .plan-heading > strong,
    .plan-price strong {
        line-height: var(--plan-heading-height);
    }
    .plan-heading > strong {
        color: var(--color-highlight);
    }
    .plan-row + .plan-row {
        border-top: 1px solid var(--border-color);
    }
    .plan-row > summary,
    .plan-body {
        padding-inline: clamp(0.25em, 1.5cqi, 0.5em);
    }
    .plan-row > summary {
        border-radius: var(--border-radius);
        padding-block: 0.4375em;
        margin-block: var(--spacing);
        overflow-wrap: anywhere;
        cursor: pointer;
        list-style: none;
    }
    .plan-row > summary::-webkit-details-marker {
        display: none;
    }
    .plan-row > summary:hover {
        background: var(--color-shade-1);
    }
    .plan-row > summary:focus-visible {
        outline: 2px solid var(--color-highlight);
        outline-offset: -2px;
    }
    .plan-row[open] .plan-chevron {
        transform: rotate(180deg);
    }
    .plan-line {
        display: block;
        margin-top: 0.2em;
    }
    .plan-price {
        max-width: max(5em, 23cqi);
        text-align: right;
    }
    .plan-body {
        padding-bottom: 1em;
    }
    .plan-action {
        display: block;
        text-align: center;
        font-weight: var(--font-weight-semibold);
        margin-top: calc(2 * var(--spacing));
    }

    .invoice-link {
        display: block;
        border-radius: var(--border-radius);
    }
    .invoice-link:hover,
    .invoice-link:focus-visible {
        background: var(--color-shade-1);
    }
    .invoice-link .invoice-action {
        color: var(--color-highlight);
    }
    button.fill-horizontally,
    summary.action-button.fill-horizontally {
        padding-inline: 1.1em;
    }
    .tag > pl-icon[icon="members"] {
        margin-inline-start: 0.15em;
    }
    h2.section-title {
        font-size: inherit;
        margin-bottom: 0;
    }
    ${planButtons}
    @media (hover: hover) {
        :is(button, summary.action-button):hover:not(.primary, .negative, [disabled]) {
            color: var(--accent);
        }
    }
    .input-label {
        padding-inline: 0;
    }
    .input-label ~ div {
        overflow-wrap: anywhere;
    }
`;
