import type { LoginStep, LoginOption } from "@padloc/core/src/credential-selection";
import type { Field, VaultItem } from "@padloc/core/src/item";
import type { Role, Values } from "./protocol";

export interface TestSite {
    origin: string;
    matches(item: VaultItem): boolean;
    options(item: VaultItem, step: LoginStep, usernames: Field[]): LoginOption[];
    acceptsSecret(secret?: string): boolean;
    allowsStep(step: LoginStep, focused?: Role, allowText?: boolean): boolean;
    allowsFill(step: LoginStep, message: { assertion?: unknown; only?: Role; values?: Values }): boolean;
}

// Webpack folds the disabled branch away before resolving dependencies.
// Even a development build with the inline picker has no HTTP exception
// unless a fixture was explicitly enabled at build time.
export function testSite(url: string) {
    if (process.env.PL_EXTENSION_HARBOR === "1") {
        const { site }: { site: TestSite } = require("../../../test/harbor/site");
        if (url === site.origin || url === site.origin + "/") return site;
    }
}
