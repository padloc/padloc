import { AsDate, Serializable } from "./encoding";

/** Encrypted as part of a vault item. The private key is PKCS #8, encoded as base64url. */
export class Passkey extends Serializable {
    credentialId = "";
    rpId = "";
    userHandle = "";
    userName = "";
    privateKey = "";

    @AsDate()
    created = new Date();

    @AsDate()
    lastUsed?: Date = undefined;

    constructor(values: Partial<Passkey> = {}) {
        super();
        Object.assign(this, values);
    }
}

// Apply an editor's order to live credentials, keeping newly synced additions at the end.
export function orderPasskeys(keys: Passkey[], order?: readonly string[]) {
    if (!order) return keys;
    const positions = new Map(order.map((id, i) => [id, i]));
    return keys
        .slice()
        .sort(
            (a, b) => (positions.get(a.credentialId) ?? order.length) - (positions.get(b.credentialId) ?? order.length)
        );
}
