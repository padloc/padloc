import { FieldType, createVaultItem, guessFieldType } from "@padloc/core/src/item";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { capitalize } from "@padloc/core/src/util";
import { translate as $l } from "@padloc/locale/src/translate";
import { fieldType, importField, ImportedItem, key } from "./fields";

export function loadPapa() {
    return import(/* webpackChunkName: "papaparse" */ "papaparse");
}

export async function parseCSV(text: string) {
    const papa = await loadPapa();
    const result = papa.parse<string[]>(text, { skipEmptyLines: true, delimitersToGuess: [",", ";", "\t"] });
    if (result.errors.length) throw new Err(ErrorCode.INVALID_CSV, $l("Failed to parse .csv file."));
    const rows = result.data.filter((row) => row.some((value) => value !== ""));
    if (!rows.length) throw new Err(ErrorCode.INVALID_CSV, $l("No rows found in .csv file."));
    return rows;
}

export interface ImportCSVColumn {
    name: string;
    displayName: string;
    type: FieldType | "name" | "tags" | "skip";
    values: string[];
}

// Manual mapping is also available for recognized CSVs. Include columns beyond the
// first row for variable-width exports and never infer types from trimmed passwords.
export function csvColumns(rows: string[][], header: boolean): ImportCSVColumn[] {
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const data = header ? rows.slice(1) : rows;
    const names = header ? rows[0].map(key) : [];
    const nameIndex = Math.max(0, names.includes("name") ? names.indexOf("name") : names.indexOf("title"));
    const tagsIndex = names.findIndex((name, i) => i !== nameIndex && ["tags", "category", "folder"].includes(name));
    return Array.from({ length: width }, (_, i) => {
        const values: string[] = [];
        for (const row of data) {
            if (row[i]) values.push(row[i]);
            if (values.length === 3) break;
        }
        const label = header ? rows[0][i] || "" : "";
        const known = fieldType(label);
        const type = known !== FieldType.Text ? known : guessFieldType({ name: label, value: values[0] });
        const name = label || (header ? $l("Column {0}", String(i + 1)) : type);
        return {
            name,
            displayName: capitalize(name),
            values,
            type: i === nameIndex ? "name" : i === tagsIndex ? "tags" : type,
        };
    });
}

export function mapCSV(rows: string[][], columns: ImportCSVColumn[], header: boolean) {
    const name = columns.findIndex((c) => c.type === "name");
    const tags = columns.findIndex((c) => c.type === "tags");
    return Promise.all(
        rows.slice(header ? 1 : 0).map((row) => {
            const fields = columns.flatMap(({ displayName, type }, i) =>
                !row[i] || type === "name" || type === "tags" || type === "skip"
                    ? []
                    : [importField(displayName, row[i], type)]
            );
            return createVaultItem({
                name: row[name] || $l("Unnamed"),
                fields,
                tags: row[tags]?.split(",").filter(Boolean) || [],
            });
        })
    );
}

export interface CSVFormat {
    value: string;
    label: string;
    // Each signature lists required columns. More specific formats precede shared browser layouts.
    signatures?: string[];
    exactHeader?: string;
    headerless?: (row: string[]) => boolean;
}

export const CSV = { value: "csv", label: "CSV" };
export const csvFormats: CSVFormat[] = [
    {
        value: "1password",
        label: "1Password (CSV)",
        signatures: ["title url username password favorite", "title url username password tags otpauth"],
    },
    {
        value: "bitwarden-csv",
        label: "Bitwarden / Vaultwarden (CSV)",
        signatures: ["type name loginusername loginpassword"],
    },
    {
        value: "dashlane",
        label: "Dashlane (CSV)",
        exactHeader: "title,note",
        signatures: [
            "username username2 title password url",
            "type accountname ccnumber",
            "type number name issuedate",
            "type firstname itemname",
        ],
    },
    { value: "lastpass", label: "LastPass (CSV)", signatures: ["url username password extra name grouping"] },
    { value: "nordpass", label: "NordPass (CSV)", signatures: ["name url username password cardnumber folder"] },
    {
        value: "proton-csv",
        label: "Proton Pass (CSV)",
        signatures: ["type name password totp vault", "type name password totp createtime"],
    },
    { value: "roboform", label: "RoboForm (CSV)", signatures: ["name url login pwd"] },
    { value: "zoho", label: "Zoho Vault (CSV)", signatures: ["passwordname passwordurl secretdata"] },
    {
        value: "truekey",
        label: "McAfee True Key (CSV)",
        signatures: ["kind name login password", "tkexportversion title"],
    },
    { value: "remembear", label: "RememBear (CSV)", signatures: ["type name website username password trash"] },
    {
        value: "firefox",
        label: "Firefox (CSV)",
        signatures: ["url username password httprealm", "url username password formactionorigin"],
    },
    {
        value: "icloud",
        label: "Apple Passwords / Safari / iCloud (CSV)",
        exactHeader: "title,url,username,password",
        signatures: ["title url username password otpauth"],
    },
    {
        value: "keepass",
        label: "KeePass / KeePassXC (CSV)",
        signatures: [
            "account loginname password website",
            "title username password url group",
            "title username password url totp",
            "title username password url notes",
        ],
    },
    {
        value: "chrome",
        label: "Google Password Manager / Chrome / Edge / Brave / Opera (CSV)",
        signatures: ["name url username password"],
    },
    {
        value: "keeper-csv",
        label: "Keeper (CSV)",
        headerless: (row) => row.length >= 7 && !row[6] && /^https?:\/\//i.test(row[4]),
    },
    {
        value: "enpass-csv",
        label: "Enpass (CSV)",
        headerless: (row) => row.some((cell, i) => i % 2 === 1 && /^\*(password|pin|security answer)$/i.test(cell)),
    },
    {
        value: "msecure",
        label: "mSecure (CSV)",
        headerless: (row) =>
            row.length >= 5 &&
            /^(Web Logins|Login|Credit Card|Secure Note)$/.test(row[1]) &&
            !/^(name|title)$/i.test(row[0]),
    },
];

export function detectCSV(rows: string[][]) {
    const header = rows[0].map(key);
    // Padloc exports start with name,tags and may contain any combination of field names.
    if (header[0] === "name" && header[1] === "tags") return CSV;
    const match = csvFormats.find(
        (format) =>
            format.exactHeader === header.join(",") ||
            format.signatures?.some((signature) => signature.split(" ").every((name) => header.includes(name)))
    );
    if (match) return match;
    // Enpass and mSecure label fields inline, so a first record can contain
    // "Username" or "Login" even though it is not a header.
    const inline = csvFormats.find((format) => format.headerless?.(rows[0]));
    if (inline) return inline;
    if (hasCSVHeader(rows[0])) return CSV;
    return csvFormats.find((format) => format.headerless && rows.some(format.headerless)) || CSV;
}

export function hasCSVHeader(row: string[]) {
    return row.some((cell) =>
        [
            "name",
            "title",
            "url",
            "login",
            "username",
            "password",
            "tags",
            "website",
            "account",
            "email",
            "notes",
            "note",
        ].includes(key(cell))
    );
}

function pairs(item: ImportedItem, cells: string[]) {
    for (let i = 0; i < cells.length; i += 2) {
        if (i + 1 === cells.length) {
            item.column("notes", cells[i]);
            break;
        }
        const name = cells[i].replace(/^\*/, "");
        const type = fieldType(name);
        item.add(
            name,
            cells[i + 1],
            cells[i].startsWith("*") &&
                ![FieldType.Password, FieldType.Credit, FieldType.Totp, FieldType.Pin].includes(type)
                ? FieldType.Password
                : type
        );
    }
}

function headerlessRow(format: string, row: string[]) {
    if (format === "keeper-csv") {
        if (row.length < 6) throw new Error("Invalid Keeper row");
        const [folder, name, login, password, url, notes] = row;
        const item = new ImportedItem(name);
        item.tags.push(folder);
        item.column("username", login);
        item.column("password", password);
        item.column("url", url);
        item.column("notes", notes);
        pairs(item, row.slice(7));
        return item;
    }
    const item = new ImportedItem(row[0]);
    if (format === "enpass-csv") {
        pairs(item, row.slice(1));
    } else {
        if (row.length < 4) throw new Error("Invalid mSecure row");
        item.name = row[0].split("|")[0];
        item.tags.push(row[2]);
        item.column("notes", row[3].replace(/\\n/g, "\n"));
        const labels =
            row[1] === "Credit Card" ? ["Card Number", "Expiry Date", "CVC"] : ["URL", "Username", "Password"];
        row.slice(4).forEach((value, i) => {
            const match = value.match(/^([^|]*)\|\d+\|([\s\S]*)$/);
            item.add(match?.[1] || labels[i] || "", match?.[2] ?? value);
        });
    }
    return item;
}

// Split at the first colon only. Preserve unstructured and continuation lines.
function namedLines(item: ImportedItem, text: string) {
    const start = item.fields.length;
    for (const line of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
        const index = line.indexOf(":");
        if (index < 1) {
            if (item.fields.length > start) item.fields[item.fields.length - 1].value += "\n" + line;
            else item.column("notes", line);
        } else {
            const label = line.slice(0, index);
            if (!["NoteType", "SecretType"].includes(label)) item.add(label, line.slice(index + 1));
        }
    }
}

const ignored = new Set([
    "fav",
    "favorite",
    "reprompt",
    "guid",
    "timecreated",
    "timelastused",
    "timepasswordchanged",
    "createtime",
    "modifytime",
    "lastmodified",
    "created",
    "lastmodifiedtime",
    "lastaccesstime",
    "expirytime",
    "formactionorigin",
    "httprealm",
    "tkexportversion",
    "autologin",
    "hexcolor",
    "protectedwithpassword",
    "subdomainonly",
    "trash",
]);

export function importCSV(rows: string[][], format: CSVFormat) {
    if (format.headerless) return Promise.all(rows.map((row) => headerlessRow(format.value, row).build()));
    const headers = rows[0].map(key);
    const source = format.value;
    const results = [];
    for (const row of rows.slice(1)) {
        const get = (name: string) => row[headers.indexOf(name)] || "";
        if (get("type") === "folder" || get("url") === "chrome://FirefoxAccounts" || get("trash") === "true") continue;
        if (source !== "roboform" && row.slice(headers.length).some(Boolean)) throw new Error("Unexpected columns");
        const nameKey = ["passwordname", "itemname", "accountname", "name", "title", "account"].find((k) => get(k));
        const item = new ImportedItem(nameKey ? get(nameKey) : "");
        const secureNote = source === "lastpass" && get("url") === "http://sn";
        for (const [i, value] of row.entries()) {
            const column = headers[i];
            if (!value || column === nameKey || ignored.has(column)) continue;
            const label = rows[0][i];
            if (source === "roboform" && (!column || column === "rffields" || column === "rffieldsv2")) {
                const match = value.match(/^(.*?)\$?,[^,]*,[^,]*,([^,]*),([\s\S]*)$/);
                if (match) {
                    const [, name, kind, content] = match;
                    if (content !== get("login") && content !== get("pwd"))
                        item.add(name, content, kind === "pwd" ? FieldType.Password : fieldType(name));
                } else item.add(label || "RfFields", value, FieldType.Password);
                continue;
            }
            if (source === "truekey" && column === "documentcontent") {
                item.add(label, value, FieldType.Password);
                continue;
            }
            switch (column) {
                case "group":
                case "grouping":
                case "category":
                case "folder":
                case "foldername":
                case "vault":
                    item.tags.push(value);
                    break;
                case "tags":
                case "collections":
                    item.tags.push(...value.split(/[,;]/).map((tag) => tag.trim()));
                    break;
                case "url":
                case "loginuri":
                case "passwordurl":
                    if (!secureNote) {
                        const urls = ["bitwarden-csv", "proton-csv", "zoho"].includes(source)
                            ? value.split(/,\s*(?=\w+:\/\/)/)
                            : [value];
                        urls.forEach((url) => item.column("url", url));
                    }
                    break;
                case "matchurl":
                    if (value !== get("url")) item.column("url", value);
                    break;
                case "additionalurls":
                case "autofillurls":
                    for (const entry of JSON.parse(value))
                        item.column("url", typeof entry === "string" ? entry : entry.url);
                    break;
                case "extra":
                    if (!secureNote || !value.startsWith("NoteType:")) {
                        item.column("notes", value);
                        break;
                    }
                    namedLines(item, value);
                    break;
                case "secretdata":
                case "customdata":
                case "fields":
                    namedLines(item, value);
                    break;
                case "customfields":
                    for (const field of JSON.parse(value))
                        item.add(
                            field.label || field.name,
                            field.value,
                            field.type === "hidden" ? FieldType.Password : fieldType(field.label || field.name)
                        );
                    break;
                case "number":
                    item.add(
                        label,
                        value,
                        get("kind") === "cc" || get("type") === "CreditCardItem" ? FieldType.Credit : FieldType.Password
                    );
                    break;
                case "code":
                    item.column("cvc", value);
                    break;
                case "type":
                case "kind":
                    break;
                case "archived":
                    if (/^(true|1)$/i.test(value)) item.tags.push("archived");
                    break;
                default:
                    item.column(label, value);
            }
        }
        results.push(item.build());
    }
    return Promise.all(results);
}
