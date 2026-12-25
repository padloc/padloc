import { Invite } from "@padloc/core/src/invite";
import { translate as $l } from "@padloc/locale/src/translate";
import { html } from "lit";
import { until } from "lit/directives/until.js";
import { formatDateFromNow } from "../lib/util";
import "./icon";

export function renderInviteMessage(message: string, name?: string, email?: string) {
    const [before, after] = message.split("{0}");
    const displayName = name?.trim();
    const identity = !email
        ? displayName || "Someone"
        : displayName
        ? html`${displayName} <span class="semibold subtle">&lt;${email}&gt;</span>`
        : html`<span class="semibold">${email}</span>`;
    return html`${before}<strong>${identity}</strong>${after}`;
}

export function renderInviteStatus({ accepted, expired, expires }: Invite) {
    return html`
        <div class="small tag ${expired ? "warning" : ""}">
            <pl-icon icon=${accepted && !expired ? "check" : "time"} class="inline"></pl-icon>
            ${expired
                ? $l("This invite has expired")
                : accepted
                ? $l("Accepted")
                : until(
                      formatDateFromNow(expires).then((date) => $l("expires {0}", date)),
                      ""
                  )}
        </div>
    `;
}
