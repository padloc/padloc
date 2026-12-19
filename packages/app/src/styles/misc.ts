import { css } from "lit";
import * as mixins from "./mixins";

export const misc = css`
    ${mixins.click(".click")}
    ${mixins.hover(".hover")}

    .ellipsis {
        ${mixins.ellipsis()};
    }

    .nowrap {
        white-space: nowrap;
    }

    .underlined {
        text-decoration: underline;
    }

    pl-icon[spin] {
        animation: spin 1s infinite;
        transform-origin: center 49%;
    }

    .tags {
        display: flex;
        overflow-x: auto;
        align-items: center;
        -webkit-overflow-scrolling: touch;
    }

    .tags.wrapping {
        flex-wrap: wrap;
        overflow: visible;
        gap: 0.5em 0;
    }

    .tags::after {
        content: "";
        display: block;
        width: 1px;
        flex: none;
    }

    .tag {
        border-radius: var(--border-radius);
        padding: var(--tag-padding, 0.5em);
        text-align: center;
        line-height: 1em;
        border: solid 1px var(--color-shade-3);
        background: color-mix(in srgb, var(--color-foreground) 1.5%, transparent);
        font-family: var(--tag-font-family, var(--font-family));
    }

    .tag.item-tag {
        border-radius: 999px;
        padding-inline: 0.6em;
    }

    .tag.colored {
        color: var(--tag-color);
        color: color-mix(in srgb, var(--tag-color) 64%, var(--color-foreground));
        background: color-mix(in srgb, var(--tag-color) 7%, var(--color-background));
        border-color: color-mix(in srgb, var(--tag-color) 32%, transparent);
    }

    .tags .tag:not(:last-child) {
        margin-right: 0.5em;
    }

    .tag.ghost {
        border: dashed 1px;
        background: transparent;
    }

    .company-name {
        color: var(--access-write-color);
    }

    .org-owner {
        color: var(--org-owner-color);
    }

    .tag.warning {
        color: var(--color-negative);
    }

    .input-wrapper {
        display: flex;
        align-items: center;
        padding: 0 10px;
    }

    .input-wrapper pl-input {
        padding: 0;
        background: transparent;
    }

    .search-wrapper {
        display: flex;
        align-items: center;
        position: sticky;
        top: var(--gutter-size);
        z-index: 5;
    }

    .search-wrapper pl-icon {
        opacity: 0.5;
        margin-left: 5px;
    }

    .search-wrapper pl-input {
        font-size: var(--font-size-small);
        height: auto;
        flex: 1;
        background: transparent;
        padding-left: 5px;
    }

    .box {
        border-radius: var(--border-radius);
        border-color: var(--box-border-color, var(--border-color));
        border-style: var(--box-border-style, solid);
        border-width: var(--box-border-width, 1px);
        overflow: hidden;
    }

    .box.highlighted {
        --box-border-color: var(--color-highlight);
        --border-color: var(--color-highlight);
    }

    .box.negative.highlighted {
        --box-border-color: var(--color-negative);
        --border-color: var(--color-negative);
    }

    .background,
    .bg {
        background: var(--color-background);
    }

    .background-dark,
    .bg-dark {
        background: var(--color-background-dark);
    }

    .uppercase {
        font-variant: all-small-caps;
        letter-spacing: 0.1em;
    }

    .font-mono {
        font-family: var(--font-family-mono);
    }

    .border-bottom {
        border-bottom: solid 1px var(--border-color);
    }

    .border-top {
        border-top: solid 1px var(--border-color);
    }

    .border-left {
        border-left: solid 1px var(--border-color);
    }

    .border-right {
        border-right: solid 1px var(--border-color);
    }

    :not(:hover) > .reveal-on-parent-hover:not(:focus-within) {
        opacity: 0;
    }

    :not(:hover) > .show-on-parent-hover,
    :hover > .hide-on-parent-hover {
        display: none;
    }

    .list-item {
        transition: box-shadow 0.2s;
    }

    .list-item:not(:first-child):not(:is(pl-popover, .popover-menu) *) {
        border-top-style: solid;
        border-top-width: 1px;
        border-top-color: var(--list-item-border-color, var(--border-color));
    }

    .list-item.box:not(:first-child) {
        margin-top: var(--spacing);
    }

    .list-item[aria-selected="true"] {
        background: var(--list-item-selected-background);
        color: var(--list-item-selected-color);
        --color-highlight: var(--list-item-selected-color-highlight);
        box-shadow: inset 0.2em 0 0 0 var(--color-highlight);
    }

    .list-item:focus:not([aria-selected="true"]) {
        color: var(--list-item-focus-color);
        box-shadow: inset 0.2em 0 0 0 var(--color-highlight);
    }

    :is(pl-popover, .popover-menu) {
        padding: 0.5em;
    }

    .popover-padded {
        padding: 0.8em;
    }

    :is(pl-popover, .popover-menu) .list-item {
        border-radius: var(--border-radius);
    }

    :is(pl-popover, .popover-menu) .list-item > pl-icon {
        font-size: var(--font-size-large);
        margin-right: 0.5em;
    }

    :is(pl-popover, .popover-menu) .list-item:is(:hover, :focus-visible, [aria-selected="true"]) {
        color: var(--accent, var(--color-highlight));
        background: var(--peach, var(--color-highlight-bg));
        background: color-mix(in srgb, currentColor 9%, transparent);
        box-shadow: none;
    }

    :is(pl-popover, .popover-menu) .list-item.hover::before {
        display: none;
    }

    .section-header {
        font-variant: all-small-caps;
        letter-spacing: 0.1em;
        ${mixins.fontWeightWithIcon(600)}
    }

    .menu-item {
        padding: 0.65em 0.75em;
        display: flex;
        align-items: center;
        border-radius: var(--border-radius);
        color: var(--menu-item-color);
        background: var(--menu-item-background);
        ${mixins.fontWeightWithIcon(css`var(--menu-item-weight)`)}
    }

    .menu-item:not(:last-child) {
        margin-bottom: calc(0.5 * var(--spacing));
    }

    .menu-item .stretch {
        width: 0;
    }

    .menu-item > :not(:last-child) {
        margin-right: var(--spacing);
    }

    ${mixins.click(".menu-item")}
    ${mixins.hover(".menu-item")}

    .menu-item[aria-selected="true"],
    :is(pl-popover, .popover-menu) .list-item[aria-selected="true"] {
        box-shadow: var(--menu-item-selected-shadow);
    }

    .menu-item[aria-selected="true"] {
        background: var(--menu-item-selected-background);
        color: var(--menu-item-selected-color);
        ${mixins.fontWeightWithIcon(css`var(--menu-item-selected-weight)`)}
    }

    .menu-item .dropdown-icon {
        transition: transform 0.3s;
    }

    .menu-item[aria-expanded="false"] .dropdown-icon {
        transform: rotate(-90deg);
    }

    .hide-scrollbar {
        scrollbar-width: none;
    }

    .hide-scrollbar::-webkit-scrollbar {
        display: none;
    }

    .settings-title {
        padding: var(--button-padding-skinny, 0.3em);
        border: var(--button-border-width, 1px) solid transparent;
    }

    pl-button.menu-button {
        --button-border-radius: var(--border-radius);
    }

    .header-title {
        font-size: var(--header-title-size);
        ${mixins.fontWeightWithIcon(css`var(--header-title-weight)`)}
    }

    .scrim {
        background: var(--color-background);
        opacity: 0.8;
    }

    .table-with-truncated-cells {
        table-layout: fixed;
    }

    .percent-column-10 {
        width: 10%;
    }

    .percent-column-20 {
        width: 20%;
    }

    .truncate {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
`;
