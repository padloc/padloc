import { AsDate, Serializable } from "./encoding";

/** Encrypted as part of a vault item. The private key is PKCS #8, encoded as base64url. */
export class Passkey extends Serializable {
    credentialId = "";
    rpId = "";
    rpName = "";
    userDisplayName = "";
    /** COSE algorithm. Credentials saved before this field was added use ES256. */
    algorithm = -7;
    userHandle = "";
    userName = "";
    privateKey = "";

    @AsDate()
    created = new Date();

    constructor(values: Partial<Passkey> = {}) {
        super();
        Object.assign(this, values);
    }
}

// Apply an editor's order to live credentials, keeping newly synced additions at the top.
export function orderPasskeys(keys: Passkey[], order?: readonly string[]) {
    if (!order) return keys;
    const positions = new Map(order.map((id, i) => [id, i]));
    return keys.slice().sort((a, b) => (positions.get(a.credentialId) ?? -1) - (positions.get(b.credentialId) ?? -1));
}
