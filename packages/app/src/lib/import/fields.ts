import { createVaultItem, Field, FieldType, FIELD_DEFS } from "@padloc/core/src/item";
import { translate as $l } from "@padloc/locale/src/translate";

export function key(name: string) {
    return name.toLowerCase().replace(/[\s_.-]/g, "");
}

export function fieldType(name: string): FieldType {
    switch (key(name)) {
        case "login":
        case "loginname":
        case "username":
        case "username2":
        case "username3":
        case "itemusername":
        case "loginusername":
        case "user":
            return FieldType.Username;
        case "password":
        case "pwd":
        case "loginpassword":
        case "privatekey":
        case "hidden":
        case "secret":
        case "securityanswer":
        case "accountnumber":
        case "ssn":
        case "socialsecuritynumber":
        case "passportnumber":
        case "licensenumber":
            return FieldType.Password;
        case "url":
        case "uri":
        case "website":
        case "loginurl":
        case "passwordurl":
        case "matchurl":
        case "personalwebsite":
        case "websiteurl":
        case "loginuri":
            return FieldType.Url;
        case "phone":
        case "phonenumber":
        case "workphonenumber":
            return FieldType.Phone;
        case "email":
        case "emailaddress":
        case "itememail":
        case "workemail":
            return FieldType.Email;
        case "notes":
        case "note":
        case "comments":
        case "comment":
        case "memo":
        case "extra":
            return FieldType.Note;
        case "totp":
        case "otp":
        case "otpsecret":
        case "otpurl":
        case "otpauth":
        case "totpuri":
        case "logintotp":
        case "onetimepassword":
        case "onetimecode":
        case "tfc:keeper":
            return FieldType.Totp;
        case "creditcardnumber":
        case "cardnumber":
        case "ccnumber":
            return FieldType.Credit;
        case "pin":
        case "pincode":
        case "cvc":
        case "cccvc":
        case "ccpin":
        case "cvv":
        case "securitycode":
        case "cardsecuritycode":
        case "verificationnumber":
        case "verification":
            return FieldType.Pin;
        default:
            return FieldType.Text;
    }
}

// Padloc's TOTP fields use six digits, SHA-1 and a 30-second period. Keep incompatible
// setup URIs as masked values so the user can still recover the original configuration.
function totpSecret(value: string) {
    let secret = value;
    if (/^otpauth:/i.test(value)) {
        try {
            const { hostname, searchParams } = new URL(value);
            if (
                hostname !== "totp" ||
                (searchParams.get("algorithm") || "SHA1").toUpperCase() !== "SHA1" ||
                (searchParams.get("digits") || "6") !== "6" ||
                (searchParams.get("period") || "30") !== "30"
            )
                return;
            secret = searchParams.get("secret") || "";
        } catch {
            return;
        }
    }
    secret = secret.replace(/\s/g, "").replace(/=+$/, "");
    return /^[a-z2-7]{2,}$/i.test(secret) ? secret : undefined;
}

export function importField(name: string, value: string, type: FieldType) {
    if (type === FieldType.Totp) {
        const secret = totpSecret(value);
        if (secret) value = secret;
        else type = FieldType.Password;
    }
    return new Field({ name, value, type });
}

export class ImportedItem {
    fields: Field[] = [];
    tags: string[] = [];
    constructor(public name = "") {}

    add(label: string, value: unknown, type = fieldType(label)) {
        if (value === undefined || value === null || value === "") return;
        if (typeof value === "object") throw new Error("Invalid field value");
        const text = String(value);
        const fieldName = label || FIELD_DEFS[type].name;
        this.fields.push(importField(fieldName, text, type));
    }

    // Labels from standard export columns can use the same translations as native fields.
    column(label: string, value: unknown) {
        const type = fieldType(label);
        switch (key(label)) {
            case "username2":
            case "username3":
                return this.add($l("Other Username"), value, type);
            case "cardholdername":
            case "cardholder":
                return this.add($l("Cardholder Name"), value);
            case "cardnumber":
            case "ccnumber":
                return this.add($l("Card Number"), value, type);
            case "cvc":
            case "cvv":
            case "verificationnumber":
                return this.add($l("CVC"), value, type);
            case "expirationdate":
            case "expirydate": {
                const text = String(value);
                return this.add(
                    $l("Expiry Date"),
                    value,
                    FIELD_DEFS.month.pattern.test(text)
                        ? FieldType.Month
                        : FIELD_DEFS.date.pattern.test(text)
                        ? FieldType.Date
                        : FieldType.Text
                );
            }
            case "fullname":
                return this.add($l("Full Name"), value);
            case "zipcode":
                return this.add($l("Zip Code"), value);
            case "address1":
                return this.add($l("Address 1"), value);
            case "address2":
                return this.add($l("Address 2"), value);
            case "city":
                return this.add($l("City"), value);
            case "country":
                return this.add($l("Country"), value);
            case "state":
                return this.add($l("State"), value);
        }
        const name = type === FieldType.Note ? $l("Notes") : type === FieldType.Text ? label : FIELD_DEFS[type].name;
        this.add(name, value, type);
    }

    build() {
        if (typeof this.name !== "string" || this.tags.some((tag) => tag && typeof tag !== "string"))
            throw new Error("Invalid item");
        const url = this.fields.find((f) => f.type === FieldType.Url)?.value;
        const name = this.name || url?.replace(/^https?:\/\//i, "") || $l("Unnamed");
        return createVaultItem({ name, fields: this.fields, tags: [...new Set(this.tags.filter(Boolean))] });
    }
}
