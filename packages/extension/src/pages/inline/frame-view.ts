import { html, nothing } from "lit";
import { keyed } from "lit-html/directives/keyed.js";
import { ref } from "lit/directives/ref.js";
import "@padloc/app/src/elements/button";
import "@padloc/app/src/elements/select";
import "@padloc/app/src/elements/site-icon";
import "@padloc/app/src/elements/logo";
import "@padloc/app/src/elements/watercolor";
import type { Button } from "@padloc/app/src/elements/button";
import type { Select } from "@padloc/app/src/elements/select";
import type { InlineData, InlineRow, SidebarDestination } from "../../lib/autofill/protocol";
import { keyHint, type FillKey } from "../../lib/autofill/keys";

export type Launch = SidebarDestination | "unlock";
interface Controls {
    bind(el: Button, id: string, launch?: Launch, key?: FillKey): void;
    finish(): void;
    showItem(index: number): void;
}
interface Launcher {
    loginKey?: boolean;
    fieldKey?: boolean;
    sidebarOpen?: boolean;
}

function dismiss(label: string, finish: () => void) {
    return html`<pl-button id="close" class="transparent round skinny" .label=${label} @click=${finish}
        ><pl-icon icon="close"></pl-icon
    ></pl-button>`;
}

export function warningView(warning: { title: string; message: string }, close: string, finish: () => void) {
    return html`<header><pl-icon icon="warning"></pl-icon><bdi>${warning.title}</bdi>${dismiss(close, finish)}</header>
        <section role="alert">${warning.message}</section>`;
}

function itemTitle(rows: InlineRow[], index: number, itemsLabel: string, select: Controls["showItem"]) {
    const row = rows[index];
    const badge = html`<pl-site-icon
        id="item-icon"
        aria-hidden="true"
        .icon=${row.icon}
        .favicon=${row.favicon}
    ></pl-site-icon>`;
    if (rows.length === 1) return html`${badge}<bdi title=${row.name}>${row.name}</bdi>`;
    const multiplePasskeys = rows.filter((row) => "passkey" in row).length > 1;
    const options = rows.map((row, value) => {
        let label = row.methodLabel ? [row.name, row.methodLabel].join(" · ") : row.name;
        if ("passkey" in row && multiplePasskeys) label += ` (${row.account})`;
        return {
            label,
            value,
            content: html`<span class="horizontal center-aligning layout"
                ><slot></slot><bdi class="ellipsis">${label}</bdi></span
            >`,
        };
    });
    // The native menu can extend beyond the frame. Use indices because names can repeat.
    return html`<pl-select
        class="transparent slim"
        .nativePicker=${true}
        .accessibleLabel=${itemsLabel}
        .options=${options}
        .selectedIndex=${index}
        @change=${(event: Event) => select((event.currentTarget as Select<number>).selectedIndex)}
        >${badge}</pl-select
    >`;
}

interface Action {
    label: string;
    icon: string;
    id?: string;
    launch?: Launch;
    primary?: boolean;
    key?: FillKey;
    account?: string;
    item?: string;
}

export function pickerView(data: InlineData, index: number, launcher: Launcher, controls: Controls) {
    const close = dismiss(data.closeLabel, controls.finish);
    const bind = (id: string, launch?: Launch, key?: FillKey) =>
        ref((el) => {
            if (el) controls.bind(el as Button, id, launch, key);
        });
    const open = (icon: string, target: Launch) =>
        html`<pl-button
            id="open"
            class="transparent round skinny"
            title=${data.openLabel}
            .label=${data.openLabel}
            ${bind("", target)}
            ><pl-icon icon=${icon}></pl-icon
        ></pl-button>`;
    const button = ({ label, icon, id = "", launch, primary, key, account, item }: Action) => {
        const shortcut = (key === "login" ? launcher.loginKey : launcher.fieldKey) ? key : undefined;
        const detail = typeof launch === "object";
        const text = html`<bdi title=${label}>${label}</bdi>`;
        const glyph = html`<pl-icon icon=${icon}></pl-icon>`;
        return html`<pl-button
            id=${detail ? "open-padloc" : launch === "unlock" ? "unlock" : nothing}
            class=${primary ? "primary" : ""}
            .label=${[label, account || item].filter(Boolean).join(" · ")}
            aria-keyshortcuts=${shortcut ? (shortcut === "login" ? "Alt+Shift+Enter" : "Alt+Enter") : nothing}
            ${bind(id, launch, shortcut)}
            ><span class="action"
                >${detail ? text : glyph}${detail ? glyph : text}${account
                    ? html`<bdi class="account" title=${account}>${account}</bdi>`
                    : nothing}${shortcut ? html`<kbd>${keyHint(shortcut)}</kbd>` : nothing}</span
            ></pl-button
        >`;
    };
    if ("locked" in data)
        return html`
            <pl-watercolor start compact animate aria-hidden="true"></pl-watercolor>
            <header>${close}</header>
            <pl-logo id="logo" draw></pl-logo>
            ${button({ label: data.openLabel, icon: "unlock", primary: true, launch: "unlock" })}
        `;
    if ("emptyLabel" in data)
        return html`
            <header>
                <bdi title=${data.emptyLabel}>${data.emptyLabel}</bdi> ${launcher.sidebarOpen && !data.popup
                    ? nothing
                    : open(data.popup ? "popup" : "sidebar", "showSuggestions")}${close}
            </header>
            <section>
                ${button({ label: data.createLabel, icon: "add", primary: true, launch: "createItem" })}
                ${button({ label: data.browseLabel, icon: "vaults", launch: "browseItems" })}
            </section>
        `;
    const row = data.rows[index];
    const detail = { itemToken: row.itemToken };
    const login = "login" in row && row.login;
    // Replace every bound control on selection, even if the labels match.
    // The native select itself must keep its focus.
    return html`<header>
            ${itemTitle(data.rows, index, data.itemsLabel, controls.showItem)}
            ${keyed(detail, login ? open("show", detail) : nothing)}${close}
        </header>
        <section>
            ${keyed(
                detail,
                html`
                    ${login
                        ? button({
                              label: data.loginLabel,
                              icon: "login",
                              id: login,
                              key: "login",
                              item: row.name,
                              primary: true,
                          })
                        : nothing}
                    ${"passkey" in row
                        ? button({
                              label: row.passkeyLabel,
                              icon: "passkey",
                              account: row.account,
                              id: row.passkey,
                              primary: true,
                          })
                        : button({
                              label: row.fieldLabel,
                              icon: row.fieldIcon,
                              id: row.field,
                              key: "field",
                              item: row.name,
                              primary: !login,
                          })}
                    ${login ? nothing : button({ label: data.openPadlocLabel, icon: "arrow-right", launch: detail })}
                `
            )}
        </section>`;
}
