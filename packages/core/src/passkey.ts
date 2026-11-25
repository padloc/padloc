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

    constructor(values: Partial<Passkey> = {}) {
        super();
        Object.assign(this, values);
    }
}
