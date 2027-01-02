import { FieldType } from "@padloc/core/src/item";
import { ImportedItem, fieldType } from "./fields";

const ENPASS = { value: "enpass", label: "Enpass (JSON)" };
const KEEPER = { value: "keeper", label: "Keeper (JSON)" };

type Folder = { id: string; name: string };
interface BitwardenExport {
    folders?: Folder[];
    collections?: Folder[];
    items: {
        name: string;
        type: number;
        notes?: string;
        folderId?: string;
        collectionIds?: string[];
        login?: { username?: string; password?: string; uris?: { uri: string }[]; totp?: string };
        fields?: { name: string; value: string; type: number }[];
        identity?: Record<string, string>;
        sshKey?: Record<string, string>;
        card?: {
            number?: string;
            cardholderName?: string;
            brand?: string;
            code?: string;
            expYear?: string;
            expMonth?: string;
        };
    }[];
}

function bitwarden(data: BitwardenExport, fileName: string) {
    const folders = new Map([...(data.folders || []), ...(data.collections || [])].map((f) => [f.id, f.name]));
    return Promise.all(
        data.items.map((record) => {
            if (!Number.isInteger(record.type) || typeof record.name !== "string")
                throw new Error("Invalid Bitwarden item");
            const item = new ImportedItem(record.name);
            item.tags.push(fileName.replace(/\.json$/i, ""));
            for (const id of [record.folderId, ...(record.collectionIds || [])]) {
                if (id && folders.has(id)) item.tags.push(folders.get(id)!);
            }
            const { login, card } = record;
            if (login) {
                item.column("username", login.username);
                item.column("password", login.password);
                for (const link of login.uris || []) item.column("url", link.uri);
                item.column("totp", login.totp);
            }
            if (card) {
                item.column("cardNumber", card.number);
                item.column("cardholderName", card.cardholderName);
                item.column("brand", card.brand);
                item.column("cvc", card.code);
                if (card.expYear)
                    item.column("expiryDate", card.expYear + "-" + String(card.expMonth || "01").padStart(2, "0"));
            }
            for (const [name, value] of Object.entries(record.identity || record.sshKey || {}))
                item.column(name, value);
            item.column("notes", record.notes);
            for (const field of record.fields || [])
                item.add(field.name || "", field.value, field.type === 1 ? FieldType.Password : FieldType.Text);
            return item.build();
        })
    );
}

interface EnpassExport {
    folders?: { uuid: string; title: string }[];
    items: {
        title: string;
        note?: string;
        trashed?: number;
        folders?: string[];
        fields?: { label: string; value: string; type: string; deleted?: number; sensitive?: number }[];
    }[];
}

function enpass(data: EnpassExport) {
    const folders = new Map(data.folders?.map((f) => [f.uuid, f.title]));
    return Promise.all(
        data.items
            .filter((record) => !record.trashed)
            .map((record) => {
                const item = new ImportedItem(record.title);
                for (const id of record.folders || []) item.tags.push(folders.get(id) || "");
                for (const field of record.fields || []) {
                    if (field.deleted || field.type === "section") continue;
                    const type = fieldType(field.type);
                    item.add(
                        field.label,
                        field.value,
                        field.sensitive && ![FieldType.Totp, FieldType.Credit, FieldType.Pin].includes(type)
                            ? FieldType.Password
                            : type
                    );
                }
                item.column("notes", record.note);
                return item.build();
            })
    );
}

interface KeeperExport {
    records: {
        title: string;
        login?: string;
        password?: string;
        login_url?: string;
        notes?: string;
        custom_fields?: Record<string, unknown>;
        folders?: { folder?: string; shared_folder?: string }[];
    }[];
}

function keeperField(item: ImportedItem, name: string, value: unknown) {
    if (Array.isArray(value)) {
        for (const entry of value) keeperField(item, name, entry);
    } else if (value && typeof value === "object") {
        for (const [key, entry] of Object.entries(value)) keeperField(item, key, entry);
    } else {
        // Keeper encodes typed fields as $type:optional label:sequence number.
        const [type, label] = name.startsWith("$") ? name.slice(1).split(":") : [name];
        item.add(label || type, value, fieldType(type));
    }
}

function keeper(data: KeeperExport) {
    return Promise.all(
        data.records.map((record) => {
            if (typeof record.title !== "string") throw new Error("Invalid Keeper record");
            const item = new ImportedItem(record.title);
            for (const folder of record.folders || [])
                item.tags.push([folder.shared_folder, folder.folder].filter(Boolean).join("/"));
            item.column("login", record.login);
            item.column("password", record.password);
            item.column("url", record.login_url);
            item.column("notes", record.notes);
            for (const [name, value] of Object.entries(record.custom_fields || {})) keeperField(item, name, value);
            return item.build();
        })
    );
}

interface ProtonField {
    fieldName: string;
    type: string;
    data: { content?: string; totpUri?: string; timestamp?: number };
    sectionFields?: ProtonField[];
}
interface ProtonVault {
    name: string;
    items: {
        aliasEmail?: string;
        state?: number;
        data: {
            metadata: { name: string; note?: string };
            type: string;
            content: Record<string, unknown>;
            extraFields?: ProtonField[];
        };
    }[];
}

function protonFields(item: ImportedItem, fields: ProtonField[]) {
    for (const field of fields) {
        if (field.sectionFields) protonFields(item, field.sectionFields);
        else
            item.add(
                field.fieldName,
                field.data.content ?? field.data.totpUri ?? field.data.timestamp,
                fieldType(field.type)
            );
    }
}

function proton(vaults: Record<string, ProtonVault>) {
    return Promise.all(
        Object.values(vaults).flatMap((vault) =>
            vault.items
                .filter((record) => record.state !== 2)
                .map(({ data, aliasEmail }) => {
                    const item = new ImportedItem(data.metadata.name);
                    item.tags.push(vault.name);
                    const { itemUsername, itemEmail, urls, passkeys, ...content } = data.content;
                    item.column("username", itemUsername);
                    item.column("email", itemEmail || aliasEmail);
                    if (Array.isArray(urls)) for (const url of urls) item.column("url", url);
                    for (const [name, value] of Object.entries(content)) {
                        if (name === "cardType") continue;
                        if (Array.isArray(value) && value.every((entry) => entry?.data || entry?.sectionFields))
                            protonFields(item, value);
                        else if (value && typeof value === "object")
                            item.add(name, JSON.stringify(value), FieldType.Password);
                        else if (name === "number" && data.type === "creditCard") item.column("cardNumber", value);
                        else item.column(name, value);
                    }
                    protonFields(item, data.extraFields || []);
                    item.column("notes", data.metadata.note);
                    return item.build();
                })
        )
    );
}

export async function importJSON(data: any, fileName: string, container: "JSON" | "ZIP" = "JSON") {
    if (data.encrypted) throw new Error("Encrypted export");
    if (data.vaults && typeof data.vaults === "object" && !Array.isArray(data.vaults)) {
        return { format: { value: "proton", label: `Proton Pass (${container})` }, items: await proton(data.vaults) };
    }
    if (
        Array.isArray(data.records) &&
        (data.shared_folders ||
            data.records.some(
                (r: KeeperExport["records"][number]) =>
                    "login_url" in r || "custom_fields" in r || "$type" in r || "login" in r || "folders" in r
            ))
    ) {
        return { format: KEEPER, items: await keeper(data) };
    }
    if (Array.isArray(data.items)) {
        if (
            data.items.length &&
            data.items.every(
                (r: EnpassExport["items"][number]) =>
                    typeof r.title === "string" && ("template_type" in r || "category" in r || "fields" in r)
            )
        ) {
            return { format: ENPASS, items: await enpass(data) };
        }
        if (
            data.encrypted === false ||
            data.items.some(
                (r: BitwardenExport["items"][number]) =>
                    r.login || r.card || r.identity || "secureNote" in r || r.sshKey
            )
        ) {
            return {
                format: { value: "bitwarden", label: `Bitwarden / Vaultwarden (${container})` },
                items: await bitwarden(data, fileName),
            };
        }
    }
    throw new Error("Unknown JSON export");
}
