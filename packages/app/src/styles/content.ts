import { css } from "lit";
import { click, fontWeightWithIcon, hover } from "./mixins";

export const content = css`
    h1 {
        font-size: var(--font-size-big);
        ${fontWeightWithIcon(700)}
    }

    h2 {
        font-size: var(--font-size-large);
        ${fontWeightWithIcon(700)}
    }

    h3 {
        font-size: var(--font-size-default);
        ${fontWeightWithIcon(700)}
    }

    h1,
    h2,
    h3 {
        margin-bottom: 0.5em;
    }

    p:not(:last-child),
    blockquote:not(:last-child) {
        margin-bottom: 0.5em;
    }

    ul,
    ol {
        padding-left: 1.5em;
        margin-bottom: 0.5em;
    }

    ul {
        list-style: disc;
    }

    ol {
        list-style: decimal;
    }

    ul ul,
    ol ol,
    ul ol,
    ol ul {
        margin-bottom: 0;
    }

    ol > li > ol {
        list-style: lower-roman;
    }

    ol > li > ol > li > ol {
        list-style: lower-alpha;
    }

    ul > li > ul {
        list-style: circle;
    }

    ul > li > ul > li > ul {
        list-style: square;
    }

    ul.plain,
    ul.unstyled {
        list-style: none;
        padding: 0;
    }

    li p:not(:last-child) {
        margin-bottom: 0;
    }

    .plan-picker {
        width: 32rem;
        max-width: 100%;
        margin: 0 auto;
        text-align: left;
    }
    .plan-picker > p {
        padding: 0 var(--spacing) var(--spacing);
    }
    .plan-picker > .plan-list {
        margin-top: var(--spacing);
    }
    .plan-list {
        --box-border-width: 0;
        max-width: 32rem;
        margin: 1em auto 0;
        container-type: inline-size;
    }
    .billing-tabs {
        margin-bottom: var(--spacing);
    }
    .plan-list[data-interval="year"] .billing-month,
    .plan-list[data-interval="month"] .billing-year {
        display: none;
    }
    .plan-row {
        --plan-icon-width: 1.95rem;
        --plan-icon-gap: 0.75rem;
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
    .plan-row summary > .stretch > strong {
        color: var(--color-highlight);
    }
    .plan-row + .plan-row {
        border-top: 1px solid var(--border-color);
    }
    .plan-row summary,
    .plan-body {
        padding-inline: clamp(0.25em, 1.5cqi, 0.5em);
    }
    .plan-row summary > pl-icon:first-child {
        width: var(--plan-icon-width);
        --spacing: var(--plan-icon-gap);
    }
    .plan-body > ul {
        margin-inline-start: calc(var(--plan-icon-width) + var(--plan-icon-gap) - 1.3em - var(--spacing));
    }
    .plan-row summary {
        border-radius: var(--border-radius);
        padding-block: 0.4375em;
        margin-block: var(--spacing);
        overflow-wrap: anywhere;
        cursor: pointer;
        list-style: none;
    }
    .plan-row summary::-webkit-details-marker {
        display: none;
    }
    .plan-row summary:hover {
        background: var(--color-shade-1);
    }
    .plan-row summary:focus-visible {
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
        max-width: max(4em, 23cqi);
        text-align: right;
    }
    .plan-body {
        padding-bottom: 1em;
    }
    a.plan-action {
        display: block;
        text-align: center;
        font-weight: var(--font-weight-semibold);
        margin-top: calc(2 * var(--spacing));
    }

    button,
    .plan-action {
        position: relative;
        box-sizing: border-box;
        padding: var(--button-padding, 0.7em);
        background: var(--button-background);
        color: var(--button-color, currentColor);
        border-width: var(--button-border-width);
        border-style: var(--button-border-style);
        border-color: var(--button-border-color);
        border-radius: var(--button-border-radius, 0.5em);
        font-weight: inherit;
        text-align: inherit;
        transition: transform 0.2s cubic-bezier(0.05, 0.7, 0.03, 3) 0s;
        --focus-outline-color: var(--button-focus-outline-color);
        box-shadow: var(--button-shadow);
    }

    button.primary,
    .plan-action {
        background: var(--button-primary-background, var(--button-background));
        color: var(--button-primary-color, var(--button-color));
    }

    a.plain,
    a.unstyled {
        text-decoration: none !important;
    }

    em {
        font-style: italic;
    }

    blockquote {
        border-left: solid 2px var(--color-shade-3);
        padding: 0.25em 0 0.25em 0.5em;
    }

    hr {
        border: none;
        border-top: solid 1px var(--color-shade-3);
        margin: 0.5em 0;
    }

    pre > code {
        display: block;
        border: solid 1px var(--color-shade-1);
        background: var(--color-shade-1);
        padding: 0.5em;
        border-radius: 0.5em;
        font-size: 0.9em;
        margin-bottom: 0.5em;
        overflow-x: auto;
    }

    ${click(":is(button, a.plan-action)")}
    ${hover(":is(button, a.plan-action)")}
`;
