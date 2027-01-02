// Both sides of the demo live in this tab. Reload to discard all changes.
import { WebPlatform } from "@padloc/app/src/lib/platform";
import type { ImportDialog } from "@padloc/app/src/elements/import-dialog";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { Client } from "@padloc/core/src/client";
import { StubMessenger } from "@padloc/core/src/messenger";
import { setPlatform } from "@padloc/core/src/platform";
import { BasicProvisioner } from "@padloc/core/src/provisioning";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { MemoryStorage } from "@padloc/core/src/storage";
import { DirectSender } from "@padloc/core/src/transport";
import { Vault } from "@padloc/core/src/vault";

async function preview() {
    const sample = new URLSearchParams(location.search).get("sample");
    const remote = new MemoryStorage();
    const mail = new StubMessenger();
    const config = new ServerConfig();
    config.verifyEmailOnSignup = false;
    const server = new Server(
        config,
        remote,
        mail,
        undefined,
        [new EmailAuthServer(mail)],
        new MemoryAttachmentStorage(),
        new BasicProvisioner(remote)
    );
    setPlatform(Object.assign(new WebPlatform(), { storage: new MemoryStorage() }));
    const { app, router } = await import("@padloc/app/src/globals");
    app.api = new Client(app.state, new DirectSender(server));
    const { App } = await import("@padloc/app/src/elements/app");
    const view = new App();
    await app.loaded;
    const progress = document.createElement("p");
    progress.style.cssText = "text-align:center; margin-top:40vh; font:1em system-ui";
    progress.textContent = "Preparing temporary demo vaults…";
    document.body.appendChild(progress);
    const email = "ada@example.test";
    await app.signup({ name: "Ada Silva", email, password: crypto.randomUUID(), authToken: "" });
    await app.setSettings({ autoLock: false, favicons: false });
    await app.updateAccount(async (account) => {
        account.settings.securityReport.compromisedPaswords = false;
    });
    const org = await app.createOrg("Harbor Works");
    const vault = await app.api.createVault(Object.assign(new Vault(), { name: "Shared Vault", org: org.info }));
    // Creating the vault advances the organization revision. Fetch it before assigning access.
    await app.fetchOrg({ id: org.id });
    await app.updateOrg(org.id, async (draft) => {
        draft.getMember({ email })!.vaults.push({ id: vault.id, readonly: false });
    });
    await app.synchronize();
    router.go("items", {}, true);
    progress.replaceWith(view);
    await view.updateComplete;

    let file: File | undefined;
    if (
        sample &&
        ["1Password.csv", "Bitwarden.json", "Custom.csv", "Custom-24.csv", "Encrypted.json"].includes(sample)
    ) {
        const response = await fetch("/samples/" + sample);
        if (!response.ok) throw new Error("Could not load the sample file");
        file = new File([await response.blob()], sample);
    }
    const { getDialog } = await import("@padloc/app/src/lib/dialog");
    await (getDialog("pl-import-dialog") as ImportDialog).show(file);
}

preview().catch((error) => {
    document.body.textContent = String(error);
    console.error(error);
});
