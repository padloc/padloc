import { FieldType } from "@padloc/core/src/item";
import { ImportedItem, fieldType } from "./fields";

export const KEEPASS_XML = { value: "keepass-xml", label: "KeePass / KeePassXC (XML)" };
export const PASSWORD_SAFE = { value: "passwordsafe", label: "Password Safe (XML)" };
export const SAFE_IN_CLOUD = { value: "safeincloud", label: "SafeInCloud (XML)" };
export const STICKY = { value: "sticky", label: "Sticky Password (XML)" };

function children(node: Element, tag: string) {
    return Array.from(node.children).filter((child) => child.localName === tag);
}

function text(node: Element, tag: string) {
    return children(node, tag)[0]?.textContent || "";
}

function keepass(root: Element) {
    // History contains previous copies of each entry. Only import direct children of groups.
    return Promise.all(
        Array.from(root.querySelectorAll("Root Group > Entry"), (entry) => {
            const item = new ImportedItem();
            const path = [];
            for (let group = entry.parentElement; group?.localName === "Group"; group = group.parentElement)
                path.unshift(text(group, "Name"));
            item.tags.push(
                path.join("/"),
                ...text(entry, "Tags")
                    .split(/[,;]/)
                    .map((tag) => tag.trim())
            );
            for (const field of children(entry, "String")) {
                const name = text(field, "Key");
                const value = text(field, "Value");
                if (name === "Title") item.name = value;
                else if (
                    field.querySelector("Value")?.getAttribute("ProtectInMemory") === "True" &&
                    fieldType(name) === FieldType.Text
                )
                    item.add(name, value, FieldType.Password);
                else item.column(name, value);
            }
            return item.build();
        })
    );
}

function passwordSafe(root: Element) {
    const delimiter = root.getAttribute("delimiter");
    return Promise.all(
        children(root, "entry").map((entry) => {
            const item = new ImportedItem(text(entry, "title"));
            item.tags.push(text(entry, "group"));
            for (const label of ["username", "password", "email", "url", "totp"])
                item.column(label, text(entry, label));
            const notes = text(entry, "notes");
            item.column("notes", delimiter ? notes.split(delimiter).join("\n") : notes);
            return item.build();
        })
    );
}

function safeInCloud(root: Element) {
    const labels = new Map(
        children(root, "label").map((label) => [label.getAttribute("id"), label.getAttribute("name")])
    );
    return Promise.all(
        children(root, "card")
            .filter((card) => card.getAttribute("template") !== "true" && card.getAttribute("deleted") !== "true")
            .map((card) => {
                const item = new ImportedItem(card.getAttribute("title") || "");
                for (const label of children(card, "label_id")) item.tags.push(labels.get(label.textContent) || "");
                for (const field of children(card, "field")) {
                    const name = field.getAttribute("name") || "";
                    const type = fieldType(field.getAttribute("type") || name);
                    item.add(name, field.textContent, type === FieldType.Text ? fieldType(name) : type);
                }
                item.column("notes", text(card, "notes"));
                return item.build();
            })
    );
}

function sticky(root: Element) {
    const groups = new Map(
        Array.from(root.querySelectorAll("Groups > Group"), (group) => [
            group.getAttribute("ID"),
            group.getAttribute("Name"),
        ])
    );
    const logins = new Map(
        Array.from(root.querySelectorAll("Logins > Login"), (login) => [login.getAttribute("ID"), login])
    );
    return Promise.all(
        Array.from(root.querySelectorAll("Accounts > Account"), (account) =>
            Array.from(account.querySelectorAll("LoginLinks > Login"), (link) => {
                const login = logins.get(link.getAttribute("SourceLoginID"));
                if (!login) throw new Error("Missing login");
                const item = new ImportedItem(account.getAttribute("Name") || "");
                item.tags.push(groups.get(account.getAttribute("ParentID")) || "");
                item.column("login", login.getAttribute("RealName") || login.getAttribute("Name"));
                item.column("password", login.getAttribute("Password"));
                item.column("url", account.getAttribute("Link"));
                item.column("notes", account.getAttribute("Comments"));
                return item.build();
            })
        ).flat()
    );
}

export async function importXML(source: string) {
    if (/<!DOCTYPE/i.test(source)) throw new Error("Unexpected XML doctype");
    const root = new DOMParser().parseFromString(source, "application/xml").documentElement;
    if (root.querySelector("parsererror")) throw new Error("Invalid XML");
    switch (root.localName) {
        case "KeePassFile":
            return { format: KEEPASS_XML, items: await keepass(root) };
        case "passwordsafe":
            return { format: PASSWORD_SAFE, items: await passwordSafe(root) };
        case "database":
            return { format: SAFE_IN_CLOUD, items: await safeInCloud(root) };
        case "root":
            if (root.querySelector("Database > Logins")) return { format: STICKY, items: await sticky(root) };
    }
    throw new Error("Unsupported XML");
}
