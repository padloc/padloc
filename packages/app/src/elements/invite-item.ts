import { orgRowStyles } from "./org-row-styles";
import { until } from "lit/directives/until.js";
import { Invite } from "@padloc/core/src/invite";
import { translate as $l } from "@padloc/locale/src/translate";
import { formatDateFromNow } from "../lib/util";
import { shared } from "../styles";
import "./icon";
import { customElement, property } from "lit/decorators.js";
import { html, LitElement } from "lit";

@customElement("pl-invite-item")
export class InviteItem extends LitElement {
    @property({ attribute: false })
    invite: Invite;

    shoudUpdate() {
        return !!this.invite;
    }

    static styles = [shared, orgRowStyles];

    render() {
        const inv = this.invite!;

        const status = inv.expired
            ? { icon: "time", class: "warning", text: $l("expired") }
            : inv.accepted
            ? { icon: "check", class: "highlight", text: $l("accepted") }
            : {
                  icon: "time",
                  class: "highlight",
                  text: (async () => $l("{0}", await formatDateFromNow(inv.expires, false)))(),
              };

        return html`
            <div class="horizontal spacing center-aligning layout">
                <pl-icon class="header-title row-icon" icon="mail"></pl-icon>

                <div class="stretch collapse">
                    <div class="semibold ellipsis">${inv.email}</div>

                    <div class="small row-details">
                        <div class="${status.class}">
                            <pl-icon icon="${status.icon}" class="inline"></pl-icon>
                            ${until(status.text)}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }
}
