import { css, html } from "lit";
import { app } from "../globals";

export const inviteCountStyles = css`
    .invite-count {
        min-width: 1.5em;
        padding: 0 0.35em;
        box-sizing: border-box;
        border-radius: 1em;
        background: var(--color-highlight);
        color: var(--color-background);
        line-height: 1.5;
        text-align: center;
    }
`;

export function inviteActions() {
    const received = app.pendingInvites.map(({ orgId, id, orgName }) => ({
        path: `invite/${orgId}/${id}`,
        label: html`<span class="stretch ellipsis text-left-aligning">${orgName}</span>`,
    }));
    const confirmations = app.orgs.flatMap((org) =>
        app.getInvitesToConfirm(org).map(({ id, email }) => ({
            path: `orgs/${org.id}/invites/${id}`,
            label: html`<span class="stretch break-words text-left-aligning">
                ${email}
                <span class="block small subtle">${org.name}</span>
            </span>`,
        }))
    );
    return [...received, ...confirmations];
}
