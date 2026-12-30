// Disposable organization preview. Both the client and the server live in this tab.
// Refresh to restore the initial company. No real accounts or email delivery.
import { WebPlatform } from "@padloc/app/src/lib/platform";
import { Account, UnlockedAccount } from "@padloc/core/src/account";
import { MemoryAttachmentStorage } from "@padloc/core/src/attachment";
import { EmailAuthServer } from "@padloc/core/src/auth/email";
import { Client } from "@padloc/core/src/client";
import { RSAKeyParams } from "@padloc/core/src/crypto";
import { AuditType, Field, FieldType, VaultItem } from "@padloc/core/src/item";
import { StubMessenger } from "@padloc/core/src/messenger";
import { Group, OrgRole, OrgMemberStatus } from "@padloc/core/src/org";
import { getCryptoProvider, setPlatform } from "@padloc/core/src/platform";
import { BasicProvisioner } from "@padloc/core/src/provisioning";
import { Server, ServerConfig } from "@padloc/core/src/server";
import { MemoryStorage } from "@padloc/core/src/storage";
import { DirectSender } from "@padloc/core/src/transport";
import { Vault } from "@padloc/core/src/vault";

const teams: [string, number, string][] = [
    ["Engineering", 26, "Developer Tools"],
    ["Infrastructure", 8, "Cloud Infrastructure"],
    ["Product", 7, "Product Analytics"],
    ["Design", 8, "Design Studio"],
    ["Customer Support", 16, "Help Desk"],
    ["Sales", 14, "Sales CRM"],
    ["Marketing", 9, "Brand & Social"],
    ["Finance", 6, "Accounting"],
    ["People Operations", 6, "Recruiting"],
    ["IT & Security", 7, "IT Administration"],
    ["Operations", 8, "Office & Travel"],
    ["Leadership", 5, "Board Documents"],
];

const logins: Record<string, string[]> = {
    "Company Shared": ["Office Wi-Fi", "Travel Portal", "Company Wiki"],
    "Developer Tools": ["GitHub", "Sentry", "Buildkite"],
    "Cloud Infrastructure": ["Cloudflare", "AWS Console"],
    "Product Analytics": ["Amplitude", "Metabase"],
    "Design Studio": ["Figma", "Adobe Creative Cloud"],
    "Help Desk": ["Zendesk", "Intercom"],
    "Sales CRM": ["Salesforce", "Calendly"],
    "Brand & Social": ["LinkedIn", "Mailchimp"],
    Accounting: ["Xero", "Stripe"],
    Recruiting: ["Greenhouse", "LinkedIn Recruiter"],
    "IT Administration": ["Google Workspace", "Jamf"],
    "Office & Travel": ["Expensify", "Office Supplies"],
    "Board Documents": ["Board Portal"],
    "Incident Response": ["PagerDuty", "Statuspage"],
    "Launch Partners": ["Partner Portal"],
};

const first =
    "Ada Mateo Sofia Noah Ines Oliver Mei Hugo Amara Leo Lina Luca Maya Sam Nia Jonas Eva Luis Priya Theo Sara Ravi Yara Omar Julia Ellis".split(
        " "
    );
const last =
    "Silva Chen Okafor Becker Jones Pereira Kim Patel Rossi Costa Khan Martin Garcia Ali Santos Mori Cruz Taylor Nguyen Bell Diaz Park Fischer Singh Murphy Ito Brown Sousa Lee".split(
        " "
    );

async function preview() {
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
    await import("@padloc/app/src/register-extendables");
    const view = document.createElement("pl-app");
    await app.loaded;
    const progress = document.createElement("p");
    progress.style.cssText = "text-align:center; margin-top:40vh; font:1em system-ui";
    progress.textContent = "Preparing Harbor Works…";
    document.body.appendChild(progress);
    await app.signup({
        name: "Ada Silva",
        email: "ada.silva@example.test",
        password: crypto.randomUUID(),
        authToken: "",
    });
    const org = await app.createOrg("Harbor Works");
    const owner = app.account as UnlockedAccount;
    const vaults = new Map<string, string>();
    for (const name of Object.keys(logins)) {
        const vault = await app.api.createVault(Object.assign(new Vault(), { name, org: org.info }));
        vaults.set(name, vault.id);
    }
    await app.fetchOrg({ id: org.id });
    const access = (name: string, readonly = false) => ({ id: vaults.get(name)!, readonly });
    // Only the owner signs in. Directory profiles have distinct public keys for fingerprints.
    const profiles = Array.from({ length: teams.reduce((sum, [, size]) => sum + size, 0) - 1 }, (_, index) => {
        const i = index + 1;
        const name = first[i % first.length] + " " + last[i % last.length];
        return Object.assign(new Account(), {
            id: crypto.randomUUID(),
            name,
            email: name.toLowerCase().replace(" ", ".") + "@example.test",
        });
    });
    let cursor = 0;
    async function prepareProfiles() {
        while (cursor < profiles.length) {
            const profile = profiles[cursor++];
            profile.publicKey = (await getCryptoProvider().generateKey(new RSAKeyParams())).publicKey;
            await remote.save(profile);
            progress.textContent = `Preparing Harbor Works · ${cursor} / ${profiles.length} profiles`;
        }
    }
    await Promise.all(Array.from({ length: 6 }, prepareProfiles));
    await app.updateOrg(org.id, async (draft) => {
        await draft.unlock(owner);
        for (const [index, profile] of profiles.entries()) {
            await draft.addOrUpdateMember({
                accountId: profile.id,
                name: profile.name,
                email: profile.email,
                publicKey: profile.publicKey,
                role: [0, 26, 99].includes(index) ? OrgRole.Admin : OrgRole.Member,
                status: [24, 74, 113].includes(index) ? OrgMemberStatus.Suspended : OrgMemberStatus.Active,
            });
        }
        const ref = ({ email, accountId }: { email: string; accountId?: string }) => ({ email, accountId });
        let start = 0;
        for (const [name, size, vault] of teams) {
            const people = draft.members.slice(start, start + size);
            draft.groups.push(
                new Group({ name, members: people.map(ref), vaults: [access(vault), access("Company Shared", true)] })
            );
            start += size;
        }
        for (const [name, indices] of [
            ["On Call", [0, 3, 7, 26, 28, 30, 101]],
            ["Product Launch", [0, 12, 35, 39, 43, 54, 68, 81]],
        ] as const) {
            draft.groups.push(
                new Group({
                    name,
                    members: indices.map((i) => ref(draft.members[i])),
                    vaults:
                        name === "On Call"
                            ? [access("Incident Response"), access("Cloud Infrastructure", true)]
                            : [access("Launch Partners"), access("Product Analytics", true)],
                })
            );
        }
        draft.members[0].vaults = [...vaults.keys()].map((name) => access(name));
        draft.members[1].vaults = [access("Cloud Infrastructure", true)];
        draft.members[35].vaults = [access("Design Studio", true)];
    });
    await app.createInvites(
        org,
        ["alex.reed", "clara.lopes", "jay.hall", "mira.das"].map((name) => name + "@example.test")
    );
    // Initializing each vault advances the organization revision.
    progress.textContent = "Preparing shared vaults…";
    for (const [label, id] of vaults) {
        const vault = await app.syncVault({ id });
        if (!vault) throw new Error("Could not load the shared vault.");
        vault.items.update(
            ...logins[label].map(
                (name) =>
                    new VaultItem({
                        id: crypto.randomUUID(),
                        name,
                        updatedBy: owner.id,
                        fields: [
                            new Field({
                                name: "Username",
                                type: FieldType.Username,
                                value: label.toLowerCase().replace(/[^a-z]+/g, ".") + "@example.test",
                            }),
                            new Field({ name: "Password", type: FieldType.Password, value: crypto.randomUUID() }),
                        ],
                    })
            )
        );
        await app.saveVault(vault);
        await app.syncVault({ id });
    }
    await app.synchronize();

    // Seed a completed audit so the demo works offline without querying a breach service.
    const reused = crypto.randomUUID();
    const examples: [string, string, AuditType, string][] = [
        ["My Vault", "Home Router", AuditType.WeakPassword, "1234"],
        ["Company Shared", "Guest Wi-Fi", AuditType.WeakPassword, "guest"],
        ["Office & Travel", "Meeting Room", AuditType.WeakPassword, "room"],
        ["My Vault", "Book Club", AuditType.ReusedPassword, reused],
        ["Brand & Social", "Newsletter", AuditType.ReusedPassword, reused],
        ["Sales CRM", "Sales Training", AuditType.ReusedPassword, reused],
        ["My Vault", "Photo Library", AuditType.CompromisedPassword, crypto.randomUUID()],
        ["Developer Tools", "Package Registry", AuditType.CompromisedPassword, crypto.randomUUID()],
        ["Help Desk", "Support Portal", AuditType.CompromisedPassword, crypto.randomUUID()],
        ["My Vault", "Gym Membership", AuditType.ExpiredItem, crypto.randomUUID()],
        ["Accounting", "Payroll Portal", AuditType.ExpiredItem, crypto.randomUUID()],
        ["IT Administration", "VPN Gateway", AuditType.ExpiredItem, crypto.randomUUID()],
    ];
    for (const vault of [...app.vaults]) {
        for (const item of vault.items) vault.items.setAuditResults(item, []);
        for (const [label, name, type, password] of examples) {
            if (vault.id !== (label === "My Vault" ? app.mainVault!.id : vaults.get(label))) continue;
            const expired = type === AuditType.ExpiredItem;
            const item = new VaultItem({
                id: crypto.randomUUID(),
                name,
                updatedBy: owner.id,
                expiresAfter: expired ? 30 : undefined,
                fields: [
                    new Field({ name: "Username", type: FieldType.Username, value: owner.email }),
                    new Field({ name: "Password", type: FieldType.Password, value: password }),
                ],
            });
            vault.items.update(item);
            if (expired) item.updated.setDate(item.updated.getDate() - 45);
            vault.items.setAuditResults(item, [{ type, fieldIndex: expired ? -1 : 1 }]);
        }
        await app.saveVault(vault);
    }
    app.publish();
    router.go(`orgs/${org.id}/members`, {}, true);
    progress.replaceWith(view);
}
preview().catch((error) => {
    document.body.textContent = String(error);
    console.error(error);
});
