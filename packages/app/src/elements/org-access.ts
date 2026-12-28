import { optionRow } from "./select-options";
import { orgRowStyles } from "./org-row-styles";
import "./search-input";
import "./drawer";
import type { Input } from "./input";
import { Org, Group } from "@padloc/core/src/org";
import { translate as $l } from "@padloc/locale/src/translate";
import { css, html, nothing, TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import { pillGroup } from "./pill-group";
import { Select } from "./select";
import "./button";
import "./list";
import "./select";
import "./vault-item";

export const accessStyles = css`
    pl-virtual-list {
        position: relative;
    }
    .member-row {
        height: 4.125rem;
        display: flex;
        flex-direction: column;
        justify-content: center;
    }
    .member-row > .section-title {
        margin-top: auto;
    }
    .member-row > div {
        padding-block: var(--spacing) calc(var(--spacing) / 2);
    }
    .member-row.divided::before {
        content: "";
        position: absolute;
        inset: 0 var(--spacing) auto;
        border-top: var(--border-width) solid var(--border-color);
    }

    .group-details {
        overflow-wrap: anywhere;
    }

    ${orgRowStyles}

    .row-details > span {
        color: var(--button-color);
    }

    .divided-list > .menu-item {
        position: relative;
    }

    .divided-list > .menu-item + .menu-item > .stretch::after {
        content: "";
        position: absolute;
        inset: calc(-0.25 * var(--spacing)) 0 auto;
        border-top: var(--border-width) solid var(--border-color);
        pointer-events: none;
    }

    @media (min-width: 801px) and (hover: hover) and (pointer: fine) and (not (any-pointer: coarse)) {
        .membership-row:not(:hover) .membership-action:not(:focus-within) {
            opacity: 0;
        }
    }

    pl-select[data-access] {
        --select-padding-left: 0.85em;
        --select-hover-color: var(--button-color);
        color: var(--button-color);
    }

    pl-select[data-access][disabled] {
        opacity: 1;
        --select-disabled-opacity: 1;
    }

    .access-controls {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        max-width: 50%;
    }

    .inherited {
        text-align: end;
        overflow-wrap: anywhere;
    }

    .inherited strong[data-access] {
        color: var(--button-color);
    }

    [data-access="write"] {
        --button-color: var(--access-write-color);
    }

    [data-access="read"] {
        --button-color: var(--access-read-color);
    }

    pl-select:is([data-access="read"], [data-access="write"]) {
        --button-background: color-mix(in srgb, var(--button-color) 12%, transparent);
        --button-border-color: color-mix(in srgb, var(--button-color) 30%, transparent);
    }

    @media (hover: hover) {
        pl-select[data-access]:not([disabled]):hover {
            --button-background: color-mix(in srgb, var(--button-color) 20%, transparent);
            --button-border-color: color-mix(in srgb, var(--button-color) 55%, transparent);
        }
    }
`;

export function accessTabs<T extends "members" | "groups" | "vaults">(
    label: string,
    tabs: T[],
    selected: T,
    onSelect: (tab: T) => void,
    content: TemplateResult,
    { scroll = true } = {}
) {
    const labels = { members: $l("Members"), groups: $l("Groups"), vaults: $l("Vaults") };
    const options = tabs.map((id) => ({ id, name: labels[id], icon: id === "groups" ? "group" : id }));
    const panelLabel = options.find((o) => o.id === selected)?.name;
    return html` <div class="horizontally-padded bottom-padded">
            ${pillGroup<T>({ label, options, selected, onSelect, panel: "access", className: "small" })}
        </div>
        ${scroll
            ? html`<pl-scroller class="stretch" id="access" role="tabpanel" aria-label=${panelLabel}
                  >${content}</pl-scroller
              >`
            : html`<div class="stretch collapse vertical layout" id="access" role="tabpanel" aria-label=${panelLabel}>
                  ${content}
              </div>`}`;
}

export function directoryMarker(managed?: boolean) {
    if (!managed) return nothing;
    const label = $l("Managed by directory sync");
    return html`<pl-icon
        class="small inline subtle"
        icon="refresh"
        role="img"
        aria-label=${label}
        title=${label}
    ></pl-icon>`;
}

export function directoryLabel() {
    return html`<span class="subtle">
        <pl-icon class="inline" icon="refresh" aria-hidden="true"></pl-icon>
        ${$l("Managed by directory sync")}
    </span>`;
}

export function membershipRow(details: TemplateResult, active: boolean, label: string, toggle?: () => void) {
    return html`<div class="membership-row padded list-item horizontal layout center-aligning spacing">
        ${details}
        ${toggle
            ? html`<pl-button class="membership-action round slim" .label=${label} @click=${toggle}>
                  <pl-icon icon=${active ? "close" : "add"}></pl-icon>
              </pl-button>`
            : nothing}
    </div>`;
}

export function membershipList<T>(
    items: T[],
    key: (item: T) => string,
    selected: Set<string>,
    heading: string,
    actionLabel: (item: T, active: boolean) => string,
    render: (item: T) => TemplateResult,
    change: (item: T, add: boolean) => void,
    canEdit: (item: T) => boolean
) {
    const joined = items.filter((item) => selected.has(key(item)));
    const available = items.filter((item) => !selected.has(key(item)) && canEdit(item));
    const renderRow = (item: T) => {
        const active = selected.has(key(item));
        return membershipRow(
            render(item),
            active,
            actionLabel(item, active),
            canEdit(item) ? () => change(item, !active) : undefined
        );
    };
    return html`<div class="padded">
        ${repeat(joined, key, renderRow)}
        ${available.length
            ? html`<div class="member-row">
                  <h2 class="padded uppercase semibold section-title">
                      <pl-icon icon="add" class="inline" aria-hidden="true"></pl-icon> ${heading}
                  </h2>
              </div>`
            : nothing}
        <div>${repeat(available, key, renderRow)}</div>
    </div>`;
}

export function groupDetails(group: Group, vaultNames: Map<string, string>, { showMemberCount = false } = {}) {
    const vaults = group.vaults.filter(({ id }) => vaultNames.has(id));
    return html` <pl-icon class="header-title row-icon" icon="group"></pl-icon>
        <span class="stretch collapse group-details">
            <span class="semibold">${group.name} ${directoryMarker(group.directoryManaged)}</span>
            <span class="small row-details">
                ${showMemberCount
                    ? html`<span
                          ><pl-icon icon="user" class="inline" role="img" aria-label=${$l("Members")}></pl-icon> ${group
                              .members.length}</span
                      >`
                    : nothing}
                ${vaults.map(
                    ({ id, readonly }) => html`
                        <span data-access=${readonly ? "read" : "write"}>
                            <pl-icon
                                class="inline"
                                role="img"
                                aria-label=${readonly ? $l("Read") : $l("Write")}
                                icon=${readonly ? "show" : "edit"}
                            ></pl-icon>
                            ${vaultNames.get(id)}
                        </span>
                    `
                )}
            </span>
        </span>`;
}

type Access = "write" | "read" | "none";
type Grant = { readonly: boolean };
export interface AccessRow {
    key: string;
    label: string;
    details: TemplateResult;
    direct?: Grant;
    groups?: (Grant & { name: string })[];
    change: (grant: Grant | null) => void;
}
const rank: Record<Access, number> = { write: 0, read: 1, none: 2 };

export function sortedAccessRows(items: AccessRow[]) {
    return items
        .map((item) => {
            const { direct, groups = [] } = item;
            const inherited: Record<"read" | "write", string[]> = { read: [], write: [] };
            for (const group of groups) inherited[group.readonly ? "read" : "write"].push(group.name);
            const minimum: Access = inherited.write.length ? "write" : inherited.read.length ? "read" : "none";
            const access: Access =
                direct && !direct.readonly ? "write" : minimum === "none" && direct ? "read" : minimum;
            return { ...item, inherited, minimum, access };
        })
        .sort((a, b) => rank[a.access] - rank[b.access]);
}

export function accessList(items: AccessRow[]) {
    return html`<div class="horizontally-padded">
        ${repeat(
            sortedAccessRows(items),
            (row) => row.key,
            (row) => renderAccessRow(row)
        )}
    </div>`;
}

export function renderAccessRow(row: ReturnType<typeof sortedAccessRows>[number], { showInherited = true } = {}) {
    const { details, label, change, inherited, minimum, access } = row;
    const options = [
        { value: "write", color: "var(--access-write-color)", label: $l("Write"), icon: "edit" },
        {
            value: "read",
            color: "var(--access-read-color)",
            label: $l("Read"),
            icon: "show",
        },
        {
            value: "none",
            color: "var(--tab-color)",
            label: $l("No access"),
            icon: "hide",
        },
    ] as const;
    const allowedOptions = options
        .filter(({ value }) => rank[value] <= rank[minimum])
        .map(({ icon, ...option }) => ({ ...option, content: optionRow(icon, option.label) }));
    return html`<div class="padded list-item">
        <div class="horizontal layout spacing center-aligning">
            ${details}
            <div class="access-controls">
                <pl-select
                    class="small slim"
                    data-access=${access}
                    .accessibleLabel=${label}
                    ?disabled=${minimum === "write"}
                    .options=${allowedOptions}
                    .value=${access}
                    @change=${(event: Event) => {
                        const value = (event.currentTarget as Select<Access>).value;
                        if (!value || minimum === "write" || (minimum === "read" && value === "none")) return;
                        change(value === minimum ? null : { readonly: value === "read" });
                    }}
                ></pl-select>
            </div>
        </div>
        ${!showInherited
            ? nothing
            : (["write", "read"] as const).map((level) =>
                  inherited[level].length
                      ? html` <div class="inherited tiny top-half-margined">
                            <strong data-access=${level}>${level === "write" ? $l("Write") : $l("Read")}</strong>
                            ${$l("via")}
                            <strong>${inherited[level].join(", ")}</strong>
                        </div>`
                      : nothing
              )}
    </div>`;
}

export function vaultAccess(
    org: Org,
    direct: (Grant & { id: string })[],
    groups: Group[],
    update: (vaults: (Grant & { id: string })[]) => void
) {
    if (!org.vaults.length)
        return html`<div class="double-padded subtle text-centering">
            ${$l("This Space does not have any vaults yet.")}
        </div>`;
    return accessList(
        org.vaults.map((vault) => ({
            key: vault.id,
            label: $l("Access to {0}", vault.name),
            details: html`<pl-vault-item
                .hideCounts=${true}
                class="stretch collapse"
                .vault=${vault}
                .org=${org}
            ></pl-vault-item>`,
            direct: direct.find((v) => v.id === vault.id),
            groups: groups.flatMap((group) =>
                group.vaults.filter((v) => v.id === vault.id).map((v) => ({ name: group.name, readonly: v.readonly }))
            ),
            change: (grant) => {
                const others = direct.filter((v) => v.id !== vault.id);
                update(grant ? [...others, { id: vault.id, ...grant }] : others);
            },
        }))
    );
}

export function memberHeading(onVisibilityChange: (visible: boolean) => void) {
    const observer = new IntersectionObserver(([entry]) => onVisibilityChange(entry.isIntersecting));
    let current: Element | undefined;
    const observe = (heading?: Element) => {
        // The virtual list also renders a temporary measurement row outside its cells.
        queueMicrotask(() => {
            if (heading?.isConnected && heading.closest(".cell")) {
                current = heading;
                observer.observe(heading);
            } else if (current && !current.isConnected) {
                observer.disconnect();
                current = undefined;
                onVisibilityChange(false);
            }
        });
    };
    return () => html`<h2 ${ref(observe)} class="padded uppercase semibold section-title">
        <pl-icon icon="add" class="inline" aria-hidden="true"></pl-icon> ${$l("Add members")}
    </h2>`;
}

export function memberToolbar(
    count: number,
    searching: boolean,
    search: string,
    toggle: () => void,
    filter: (value: string) => void,
    canAdd: boolean,
    headingVisible: boolean,
    jump: () => void
) {
    return html`
        <div class="horizontal layout center-aligning horizontally-padded">
            <div class="stretch small left-margined horizontal spacing center-aligning layout">
                <strong>${count}</strong>
                <span class="uppercase semibold">${$l("Members")}</span>
            </div>
            <pl-button
                class="transparent"
                ?toggled=${searching}
                .label=${searching ? $l("Cancel") : $l("Search members")}
                @click=${toggle}
            >
                <pl-icon icon="search"></pl-icon>
            </pl-button>
            <pl-button
                class="transparent"
                .label=${$l("Add members")}
                ?hidden=${headingVisible}
                ?disabled=${!canAdd}
                @click=${jump}
            >
                <pl-icon icon="add"></pl-icon>
            </pl-button>
        </div>
        <pl-drawer ?collapsed=${!searching} ?inert=${!searching}>
            <div class="padded">
                <pl-search-input
                    id="memberSearch"
                    cancellable
                    placeholder=${$l("Search members")}
                    .value=${search}
                    @input=${(event: Event) => filter((event.currentTarget as Input).value)}
                    @cancel=${toggle}
                ></pl-search-input>
            </div>
        </pl-drawer>
    `;
}
