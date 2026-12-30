import type { App } from "../../packages/core/src/app";
import type { Router } from "../../packages/app/src/lib/route";

describe("Group navigation", () => {
    it("keeps a renamed group open and replaces a deleted group's route with the list", () => {
        const email = `groups-${Date.now()}@example.com`;
        const name = "Design / R&D #1";
        const confirm = cy.stub().as("confirm");
        cy.on("window:confirm", confirm);
        cy.signup(email);
        cy.window()
            .then(async (win) => {
                const { app, router } = win as unknown as { app: App; router: Router };
                const org = await app.createOrg("Group navigation");
                const group = await app.createGroup(org, name, [{ email }], []);
                const list = `orgs/${org.id}/groups`;
                router.go(list);
                return { app, router, list, orgId: org.id, groupId: group.id };
            })
            .then(({ app, router, list, orgId, groupId }) => {
                const detail = `/${list}/${groupId}`;
                cy.get("pl-org-view").shadow().contains(".menu-item", name).click();
                cy.location("pathname").should("eq", detail);
                cy.get("pl-group-view").shadow().find("#nameInput").should("have.prop", "value", name);
                const members = `orgs/${orgId}/members`;
                cy.then(() => router.go(members));
                cy.location("pathname").should("eq", "/" + members);
                cy.get("pl-member-view").should("exist");
                cy.then(() => router.go(`${list}/${encodeURIComponent(name)}`));
                cy.location("pathname").should("eq", detail);
                cy.then(() => {
                    const updated = app.getOrg(orgId)!.clone();
                    const group = updated.getGroupById(groupId)!;
                    group.directoryManaged = true;
                    group.name = "Research";
                    app.putOrg(updated);
                });
                cy.get("pl-group-view").shadow().find("#nameInput").should("have.prop", "value", "Research");
                cy.get("pl-org-view")
                    .shadow()
                    .contains(".menu-item", "Research")
                    .should("have.attr", "aria-selected", "true");
                cy.location("pathname").should("eq", detail);
                cy.then(() => {
                    const updated = app.getOrg(orgId)!.clone();
                    updated.groups = [];
                    app.putOrg(updated);
                });
                cy.location("pathname").should("eq", "/" + list);
                cy.get("pl-org-view").shadow().find(".pane").should("not.have.class", "open");
                cy.go("back");
                cy.location("pathname").should("eq", "/" + members);
                cy.get("@confirm").should("not.have.been.called");
            });
    });
});
