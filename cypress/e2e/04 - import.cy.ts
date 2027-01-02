describe("Import data", () => {
    // Passwords only reveal on trusted mouse input. Chromium expects coordinates
    // in the runner viewport, including the offset and scale of the app iframe.
    function hover($target: JQuery<HTMLElement>) {
        const app = $target[0].ownerDocument.defaultView!;
        const frame = window.top!.document.querySelector("iframe.aut-iframe")!.getBoundingClientRect();
        const { x, y } = Cypress.dom.getElementCoordinatesByPosition($target, "center").fromElViewport;
        return Cypress.automation("remote:debugger:protocol", {
            command: "Input.dispatchMouseEvent",
            params: {
                type: "mouseMoved",
                x: frame.left + x * (frame.width / app.innerWidth),
                y: frame.top + y * (frame.height / app.innerHeight),
            },
        });
    }

    it("replaces a failed selection, reviews columns and saves only the confirmed file", () => {
        cy.signup(`import-${Math.floor(Math.random() * 1e8)}@example.com`);
        cy.contains("pl-button", "Import Data").click();
        cy.doWithin(["pl-app", "pl-import-dialog"], () => {
            const choose = (contents: string, fileName: string) =>
                cy
                    .get("input[type=file]")
                    .selectFile({ contents: Cypress.Buffer.from(contents), fileName }, { force: true });
            cy.contains("Select File").should("be.visible");
            cy.contains(".file-row pl-button", "Choose file").should("be.visible");
            cy.get(".file-row pl-button pl-icon[icon=upload]").should("be.visible");
            cy.get(".file-row").should(($row) => {
                expect($row.find("pl-button").width()).to.equal($row.width());
            });
            cy.get(".file-info").should("not.exist");
            cy.get("#vaultSelect").should("be.visible");
            cy.get("footer pl-button.primary").should("have.attr", "disabled");
            choose(
                '{"encrypted":false,"items":[{"name":"Sample","type":1,"login":{"username":"demo"}}]}',
                "Bitwarden.json"
            );
            cy.get(".file-info")
                .should("contain.text", "Bitwarden.json")
                .and("contain.text", "Bitwarden / Vaultwarden (JSON)");
            cy.get(".file-row > pl-icon").should("have.attr", "icon", "file-code");
            cy.get(".file-row pl-button")
                .should("not.contain.text", "Choose file")
                .and("have.prop", "label", "Choose file");
            cy.get(".file-row pl-button pl-icon[icon=edit]").should("be.visible");
            choose("name,url,username,password\nWrong,https://wrong.test,user,skip", "chrome.csv");
            cy.contains("pl-button", "Show Preview").should("not.have.attr", "disabled");
            choose('{"encrypted":true,"items":[]}', "encrypted.json");
            cy.get('[role="alert"]').should("be.visible");
            cy.get("footer pl-button.primary").should("have.attr", "disabled");
            choose(
                'name,tags,username,password\nExample,Work,"Doe, Ada",private-value\nSecond,Home,ada,other',
                "custom.csv"
            );
            cy.contains("First row contains field names").should("be.visible");
            cy.get("#formatSelect").shadow().find("option").first().should("contain.text", "Custom CSV");
            const usernameHeading = () => cy.contains("h2", "username (Column 3)");
            usernameHeading().find("pl-icon").should("have.attr", "icon", "user");
            usernameHeading().siblings("pl-select").shadow().find("select").select("Password", { force: true });
            usernameHeading().find("pl-icon").should("have.attr", "icon", "lock");
            cy.contains("private-value").should("not.exist");
            cy.get(".sample-values").should("not.exist");
            cy.contains("Show sample values").click();
            const column = (label: string) => cy.get(`pl-select[label="${label} Column"]`).shadow();
            const selected = (label: string) => column(label).find("select button, .fallback");
            selected("Name").find('pl-icon[icon="text"]').should("be.visible");
            selected("Tags").find('pl-icon[icon="tags"]').should("be.visible");
            selected("Name").find(".tag").should("have.length", 2).first().should("have.text", "Example");
            selected("Tags").find(".tag").should("have.length", 2).first().should("have.text", "Work");
            column("Name").find("option").eq(2).should("contain.text", "Doe, Ada");
            column("Tags").find("option").eq(3).should("contain.text", "Doe, Ada");
            cy.contains(".tag", "private-value").should("exist");
            usernameHeading()
                .siblings(".sample-values")
                .find(".tag")
                .should("have.length", 2)
                .first()
                .should("have.text", "Doe, Ada");
            column("Name").find("select").select(2, { force: true });
            selected("Name").find(".tag").first().should("have.text", "Doe, Ada");
            column("Tags").find("select").select("None", { force: true });
            selected("Tags").find(".tag").should("not.exist");
            cy.contains("Show sample values").click();
            cy.get(".sample-values").should("not.exist");
            column("Name").find("select").should("not.contain.text", "Doe, Ada");
            const preview = () => cy.contains("pl-button", "Show Preview").click();
            const row = (name: string) => cy.get(`pl-virtual-list .cell .list-item[aria-label="${name}"]`);
            const multiSelect = () => cy.get('header pl-button[title="Select Items"]');
            const item = (name: string) => row(name).find("pl-vault-item-list-item");
            preview();
            cy.get("header").should("not.contain.text", "custom.csv");
            multiSelect().find('pl-icon[icon="list-check"]').should("be.visible");
            cy.get('header pl-button[title="Deselect All"]').should("not.be.visible");
            row("Doe, Ada").should("have.attr", "role", "listitem");
            item("Doe, Ada").shadow().find("pl-item-icon").should("be.visible");
            row("Doe, Ada").click("left");
            cy.contains("pl-button", "Import 2 Items").should("be.visible");
            multiSelect().click();
            multiSelect().shadow().find("button").should("have.attr", "aria-pressed", "true");
            row("Doe, Ada").should("have.attr", "role", "checkbox");
            row("Doe, Ada").should("have.attr", "aria-checked", "true");
            cy.get('header pl-button pl-icon[icon="checkall"]').should("be.visible");
            cy.get('header pl-button[title="Deselect All"]').click();
            cy.get("footer pl-button.primary").should("have.attr", "disabled");
            cy.get('header pl-button[title="Select All"]').click();
            item("ada").should("have.css", "opacity", "1");
            row("ada").click("left");
            item("ada").should("have.css", "opacity", "0.5");
            item("ada").shadow().find('pl-icon[icon="checkbox-unchecked"]').should("be.visible");
            multiSelect().click();
            multiSelect().should("not.have.attr", "toggled");
            cy.get('header pl-button[title="Select All"]').should("not.be.visible");
            row("ada").should("not.have.attr", "aria-checked");
            row("ada").should("have.attr", "aria-description", "Excluded from import");
            item("ada").shadow().find('pl-icon[icon="remove"]').should("be.visible");
            item("Doe, Ada").shadow().find("pl-item-icon").should("be.visible");
            item("ada").should("have.css", "opacity", "0.5");
            item("Doe, Ada").should("have.css", "opacity", "1");
            row("ada").click("left");
            cy.contains("pl-button", "Import 1 Item").should("be.visible");
            multiSelect().click();
            row("ada").should("have.attr", "aria-checked", "false");
            cy.contains("pl-button", "Back").click();
            preview();
            row("ada").should("have.attr", "aria-checked", "false");
            cy.contains("pl-button", "Back").click();
            choose(
                "Name,Url,MatchUrl,Login,Pwd,Note,Folder\nExample,https://example.test,,alice,private-value,hello,Home\nSkip,https://skip.test,,bob,other,,Work",
                "roboform.csv"
            );
            cy.get("#formatSelect").should("have.prop", "value").its("value").should("equal", "roboform");
            preview();
            multiSelect().should("not.have.attr", "toggled");
            cy.contains("pl-button", "Import 2 Items").should("be.visible");
            const password = () => item("Example").shadow().contains(".item-field", "Password");
            password()
                .should("not.contain.text", "private-value")
                .trigger("pointerenter", { pointerType: "mouse", force: true });
            password().should("not.contain.text", "private-value");
            if (Cypress.isBrowser({ family: "chromium" })) {
                password().then(hover);
                password().should("contain.text", "private-value");
                multiSelect().then(hover);
                password().should("not.contain.text", "private-value");
            }
            multiSelect().click();
            row("Skip").click("left");
            multiSelect().click();
            cy.window().then(({ app }) => expect(app.mainVault!.items.size).to.equal(0));
            cy.contains("pl-button", "Import 1 Item").click();
        });
        cy.contains("Import Complete").should("be.visible");
        cy.window().then(async (window) => {
            const { app } = window;
            await app.synchronize();
            const items = [...app.mainVault!.items];
            expect(items.map((item) => item.name)).to.deep.equal(["Example"]);
            expect(items[0].tags).to.deep.equal(["Home"]);
            expect(items[0].fields.find((field) => field.type === "password")?.value).to.equal("private-value");
        });
    });
});
