import { css } from "lit";
import { customScrollbar, fontWeightWithIcon, glassLayer } from "./mixins";

export const base = css`
    :host {
        font-family: inherit;
    }

    [hidden] {
        display: none !important;
    }

    [invisible] {
        opacity: 0;
        pointer-events: none !important;
    }

    [disabled] {
        opacity: 0.5;
        pointer-events: none !important;
    }

    :focus-visible {
        box-shadow: inset var(--focus-outline-color, var(--color-primary)) 0 0 0 2px;
        z-index: 1;
    }

    code {
        font-family: var(--font-family-mono);
    }

    strong {
        ${fontWeightWithIcon(700)}
    }

    ul.bullets {
        list-style: disc;
        padding-left: 2em;
    }

    .text-centering {
        text-align: center;
    }

    .text-left-aligning {
        text-align: left;
    }

    .text-right-aligning {
        text-align: right;
    }

    .micro {
        font-size: var(--font-size-micro);
    }

    .tiny {
        font-size: var(--font-size-tiny);
    }

    .small {
        font-size: var(--font-size-small);
    }

    .large {
        font-size: var(--font-size-large);
    }

    .big {
        font-size: var(--font-size-big);
    }

    .huge {
        font-size: var(--font-size-huge);
    }

    .giant {
        font-size: var(--font-size-giant);
    }

    .enormous {
        font-size: 4em;
    }

    .card {
        border-radius: var(--border-radius);
        position: relative;
        isolation: isolate;
        border: solid 1px var(--border-color);
    }
    .card::before {
        ${glassLayer()}
    }

    .card.negative {
        color: var(--color-negative);
    }

    .section-title {
        color: var(--accent, var(--color-highlight));
    }

    .highlight,
    .highlighted {
        color: var(--color-highlight);
    }

    .highlight.negative,
    .highlighted.negative {
        color: var(--color-negative);
    }

    .thin {
        ${fontWeightWithIcon(css`var(--font-weight-thin)`)}
    }

    .extralight {
        ${fontWeightWithIcon(css`var(--font-weight-extralight)`)}
    }

    .regular {
        ${fontWeightWithIcon(css`var(--font-weight-regular)`)}
    }

    .light {
        ${fontWeightWithIcon(css`var(--font-weight-light)`)}
    }

    .semibold {
        ${fontWeightWithIcon(css`var(--font-weight-semibold)`)}
    }

    .bold {
        ${fontWeightWithIcon(css`var(--font-weight-bold)`)}
    }

    .mono {
        font-family: var(--font-family-mono);
    }

    .subtle {
        opacity: 0.7;
    }

    .faded {
        opacity: 0.5;
    }

    .rounded {
        border-radius: 0.5em;
    }

    .round {
        border-radius: 100%;
    }

    .background {
        background: var(--color-background);
    }

    .break-words {
        word-break: break-word;
    }

    pl-menu,
    header {
        -webkit-app-region: drag;
    }

    ${customScrollbar()}
`;
