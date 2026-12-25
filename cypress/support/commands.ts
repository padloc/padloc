Cypress.Commands.add("clearIndexedDb", () => {
    cy.window().then((_window) => {
        return new Promise((resolve) => {
            _window.indexedDB.databases().then((dbs) => {
                dbs.forEach((db) => {
                    _window.indexedDB.deleteDatabase(db.name);
                });
                resolve(null);
            });
        });
    });
});

Cypress.Commands.add("clearEmails", () => {
    return cy.request("DELETE", "http://localhost:1080/email/all");
});

Cypress.Commands.add("getCodeFromEmail", (options: any = {}) => {
    const getCode = () => {
        return cy.request("http://localhost:1080/email").then((res) => {
            const latest = res.body.sort((a, b) => (a.time > b.time ? -1 : 1))[0];
            if (!latest) {
                return null;
            }
            const matchCode = latest.text.match(/(\d{6})/);
            return matchCode && matchCode[1];
        });
    };

    const resolveValue = () => {
        getCode().then((value) => {
            // @ts-ignore
            return cy.verifyUpcomingAssertions(value, options, {
                onRetry: resolveValue,
            });
        });
    };

    return resolveValue();
});

Cypress.Commands.add("doWithin", ([first, ...rest]: string[], fn: () => void, delay: number = 0) => {
    cy.wait(delay);
    cy.get(first).within(() => {
        if (rest.length) {
            cy.doWithin(rest, fn);
        } else {
            fn();
        }
    });
});

Cypress.Commands.add("typeWithin", (selector, text, options) => {
    cy.get(selector).within(() => cy.get("input, textarea").type(text, options));
});

Cypress.Commands.add("signup", (email: string) => {
    cy.env(["password"], { log: false }).then(({ password }) => {
        cy.clearCookies();
        cy.clearLocalStorage();
        cy.clearIndexedDb();
        cy.clearEmails();

        cy.visit("/");

        const { name } = Cypress.expose();

        cy.doWithin(["pl-app", "pl-start", "pl-login-signup"], () => {
            cy.typeWithin("pl-input#emailInput", email);
            cy.get("pl-button#submitEmailButton").click({ force: true });
        });

        cy.doWithin(
            ["pl-app", "pl-prompt-dialog"],
            () => {
                cy.getCodeFromEmail()
                    .should("not.be.null")
                    .then((code) => {
                        cy.typeWithin("pl-input", code, { force: true });

                        cy.get("pl-button#confirmButton").click({ force: true });
                    });
            },
            200
        );

        // Wait for the authentication request to be completed
        cy.url().should("include", "authToken");

        cy.doWithin(["pl-app", "pl-start", "pl-login-signup"], () => {
            // Enter name
            cy.typeWithin("pl-drawer:eq(2) pl-input", name, { force: true });

            // Accept TOS
            cy.get("pl-drawer:eq(2) input#tosCheckbox").click({ force: true });

            // Continue
            cy.get("pl-button:eq(2)").click({ force: true });

            // Choose a different password
            cy.get("pl-drawer:eq(5) pl-button:eq(1)").click({ force: true });
        });

        // Choose my own
        cy.doWithin(["pl-app", "pl-alert-dialog"], () => cy.get("pl-button:eq(2)").click({ force: true }), 200);

        // Type master password
        cy.doWithin(
            ["pl-app", "pl-prompt-dialog"],
            () => {
                cy.typeWithin("pl-input[label='Enter Master Password']", password, { force: true });
                cy.get("pl-button#confirmButton").click({ force: true });
            },
            200
        );

        // Wait for password scoring to show the warning before accepting it.
        cy.doWithin(["pl-app", "pl-alert-dialog"], () => {
            cy.contains("pl-button", "Use Anyway").should("be.visible").click();
        });

        cy.doWithin(["pl-app", "pl-start", "pl-login-signup"], () => {
            // Continue signup
            cy.get("pl-drawer:eq(5) pl-button:eq(3)").click({ force: true });

            // Repeat master password
            cy.typeWithin("pl-drawer:eq(6) pl-password-input#repeatPasswordInput", password, { force: true });

            // Continue signup
            cy.get("pl-drawer:eq(6) pl-button#confirmPasswordButton").click({ force: true });

            // Wait for success
            cy.url({ timeout: 10000 }).should("include", "/signup/success");

            // Done!
            cy.get("pl-drawer:eq(7) pl-button").click({ force: true });
        });

        cy.url().should("include", "/items");
    });
});

Cypress.Commands.add("login", (email: string) => {
    cy.env(["password"], { log: false }).then(({ password }) => {
        cy.clearCookies();
        cy.clearLocalStorage();
        cy.clearIndexedDb();
        cy.clearEmails();

        cy.visit("/");

        cy.doWithin(["pl-app", "pl-start", "pl-login-signup"], () => {
            cy.get("pl-input#emailInput").find("input").type(email);

            cy.get("pl-button#submitEmailButton").click({ force: true });
        });

        cy.doWithin(
            ["pl-app", "pl-prompt-dialog"],
            () => {
                cy.getCodeFromEmail()
                    .should("not.be.null")
                    .then((code) => cy.typeWithin("pl-input", code, { force: true }));

                cy.get("pl-button#confirmButton").click({ force: true });
            },
            200
        );

        // Wait for the authentication request to be completed
        cy.url().should("include", "authToken");

        cy.doWithin(["pl-app", "pl-start", "pl-login-signup"], () => {
            cy.typeWithin("pl-drawer:eq(3) pl-password-input#loginPasswordInput", password, { force: true });

            cy.get("pl-drawer:eq(3) pl-button#loginButton").click({ force: true });
        });

        cy.doWithin(
            ["pl-app", "pl-alert-dialog"],
            () => {
                // Add trusted device
                cy.get("pl-button:eq(0)").click({ force: true });
            },
            200
        );

        cy.url({ timeout: 10000 }).should("include", "/items");
    });
});

Cypress.Commands.add("lock", () => {
    cy.visit("/");

    // Open menu
    cy.doWithin(["pl-app", "pl-items", "pl-items-list"], () => {
        cy.get("pl-button.menu-button:eq(0)").click({ force: true });
    });

    // Click lock
    cy.doWithin(["pl-app", "pl-menu"], () => cy.get("pl-button.menu-footer-button:eq(0)").click({ force: true }));

    cy.url().should("include", "/unlock");
});

Cypress.Commands.add("unlock", (email: string) => {
    cy.env(["password"], { log: false }).then(({ password }) => {
        cy.visit("/");

        cy.doWithin(
            ["pl-app", "pl-start", "pl-unlock"],
            () => {
                cy.get("pl-input[label='Logged In As']").find("input").should("have.value", email);

                cy.typeWithin("pl-password-input#passwordInput", password, { force: true });

                cy.get("pl-button#unlockButton").click({ force: true });
            },
            1000
        );

        cy.url().should("include", "/items");
    });
});
