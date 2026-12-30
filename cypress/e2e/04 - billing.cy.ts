describe("Sandboxed billing content", () => {
    const checkout = "https://example.test/checkout";
    const invoice = "https://example.test/invoice";

    beforeEach(() => {
        cy.visit("/");
        cy.get("pl-app.loaded");
        cy.window().then((win) => {
            const billing = win.document.createElement("pl-provisioning-content");
            Object.assign(billing, {
                message: {
                    type: "html",
                    styles: "",
                    content: `
                        <details data-dialog open><summary>Upgrade</summary><p>Business</p></details>
                        <a href="${checkout}">Try for 30 days</a>
                        <a href="${invoice}"><button>View invoice</button></a>
                        <a href="https://user@example.test/">Invalid</a>
                    `,
                },
                showDialog: cy.stub().as("dialog").resolves(),
            });
            cy.stub(win, "open").as("open");
            billing.style.cssText = "position:fixed;inset:0;z-index:10000;background:white";
            win.document.body.append(billing);
        });
        cy.get("pl-provisioning-content").shadow().find("iframe").as("frame");
        cy.get("@frame").should("have.attr", "sandbox", "allow-same-origin");
        cy.get("@frame")
            .its("0.contentDocument.body")
            .should("not.be.empty")
            .then((body: HTMLElement) => {
                // Model WebKit's scriptless sandbox in Chromium. Allow native activation
                // while preventing the click from reaching JS listeners on the controls.
                body.addEventListener("click", (event) => event.stopImmediatePropagation(), true);
                cy.wrap(Cypress.$(body)).as("billing");
            });
    });

    it("opens the plan picker once per activation, never on render", () => {
        cy.get("@dialog").should("not.have.been.called");
        cy.get("@billing").contains("Upgrade").click();
        cy.get("@dialog").should(
            "have.been.calledOnceWithExactly",
            { type: "html", content: "<p>Business</p>", styles: "" },
            "Upgrade"
        );
        cy.get("@billing")
            .contains("Upgrade")
            .should(($control) => {
                expect($control[0].ownerDocument.activeElement).to.equal($control[0]);
            })
            .click();
        cy.get("@dialog").should("have.been.calledTwice");
    });

    it("keeps destinations private and routes validated links and buttons through the app", () => {
        cy.get("@billing").find("[href]").should("not.exist");
        cy.get("@billing").contains("Invalid").click();
        cy.get("@open").should("not.have.been.called");
        cy.get("@billing").contains("Try for 30 days").click();
        cy.get("@open").should("have.been.calledOnceWithExactly", checkout, "_blank");
        cy.get("@billing").contains("View invoice").click();
        cy.get("@open").should("have.been.calledTwice").and("have.been.calledWithExactly", invoice, "_blank");
    });

    it("loads the bundled Nunito weights in the frame", () => {
        cy.get("@billing").should(($body) => {
            const weights: string[] = [];
            $body[0].ownerDocument.fonts.forEach((face) => {
                if (face.family.includes("Nunito") && face.status === "loaded") {
                    expect($body[0].ownerDocument.defaultView!.parent.document.fonts.has(face)).to.equal(false);
                    weights.push(face.weight);
                }
            });
            expect(weights).to.have.members(["200", "300", "400", "600", "700"]);
        });
    });
});
