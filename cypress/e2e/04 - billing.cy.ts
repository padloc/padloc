describe("Sandboxed billing content", () => {
    const checkout = "https://example.test/checkout";
    const invoice = "https://example.test/invoice";

    let openWindow: sinon.SinonStub;
    const confirmation = "pl-open-link-dialog[open]";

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
            openWindow = cy.stub(win, "open").as("open").returns(win);
            const picker = win.document.createElement("pl-alert-dialog") as HTMLElement & {
                show(options: { message: HTMLElement; zIndex: number }): Promise<number>;
            };
            picker.id = "test-picker";
            win.document.querySelector("pl-app")!.append(picker);
            void picker.show({ message: billing, zIndex: 20 });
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
        cy.get(confirmation).should("not.exist");
    });

    it("only retries a blocked link on explicit confirmation and keeps the URL private", () => {
        openWindow.onFirstCall().returns(null);
        cy.get("@billing").contains("Try for 30 days").click();
        cy.get("@open").should("have.been.calledOnceWithExactly", checkout, "_blank");
        cy.get(confirmation)
            .shadow()
            .find(".dialog-body")
            .should("contain.text", "example.test")
            .and("not.contain.text", "/checkout");
        cy.get(confirmation).shadow().contains("pl-button", "Open").click();
        cy.get("@open").should("have.been.calledTwice");
        cy.then(() => expect(openWindow.secondCall.args).to.deep.equal([checkout, "_blank"]));
        cy.get(confirmation).should("not.exist");
    });

    it("leaves the plan picker open on cancel without retrying", () => {
        openWindow.returns(null);
        cy.get("@billing").contains("Try for 30 days").click();
        cy.get(confirmation).shadow().contains("pl-button", "Cancel").click();
        cy.get(confirmation).should("not.exist");
        cy.get("@open").should("have.been.calledOnce");
        cy.get("#test-picker[open]").should("be.visible");
        cy.get("pl-app").should("have.class", "dialog-open");
        cy.get("@billing").contains("Try for 30 days").should("be.visible");
    });

    it("dismisses only the confirmation on Escape", () => {
        openWindow.returns(null);
        cy.get("@billing").contains("View invoice").click();
        cy.get(confirmation).shadow().find("pl-button").first().trigger("keydown", { key: "Escape", composed: true });
        cy.get(confirmation).should("not.exist");
        cy.get("#test-picker[open]").should("be.visible");
        cy.get("@open").should("have.been.calledOnce");
    });

    it("keeps the confirmation open if the browser blocks the retry", () => {
        openWindow.returns(null);
        cy.get("@billing").contains("View invoice").click();
        cy.get(confirmation).shadow().contains("pl-button", "Open").click();
        cy.get(confirmation).shadow().contains("Allow pop-ups").should("be.visible");
        cy.get("@open").should("have.been.calledTwice");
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
