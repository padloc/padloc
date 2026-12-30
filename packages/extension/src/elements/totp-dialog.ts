import type { App } from "@padloc/core/src/app";
import { translate as $l } from "@padloc/locale/src/translate";
import type { Input } from "@padloc/app/src/elements/input";
import type { Select } from "@padloc/app/src/elements/select";
import { credentialStyles, credentialPrompt, itemOption, createItemOption, newItemFields } from "./credential-dialog";
import { Dialog } from "@padloc/app/src/elements/dialog";
import { alert, getDialog } from "@padloc/app/src/lib/dialog";
import "@padloc/app/src/elements/select";
import { html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import browser, { Tabs } from "webextension-polyfill";
import type { TotpSetup } from "../lib/autofill/protocol";
import { pickerOrigin } from "../lib/autofill/options";
import { destinations, parseSetup, saveSetup, Destination } from "../lib/autofill/totp-setup";

async function decode(value: string) {
    if (!value.startsWith("data:image/png;base64,")) return value;
    const image = new Image();
    image.src = value;
    await image.decode();
    if (image.naturalWidth !== 540 || image.naturalHeight !== 540) return "";
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 540;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const { default: jsQR } = await import(/* webpackChunkName: "jsqr" */ "jsqr");
    return jsQR(ctx.getImageData(0, 0, 540, 540).data, 540, 540)?.data || "";
}

interface SetupDetails {
    origin: string;
    account: string;
    choices: Destination[];
    favicon?: string;
}

type Selection = { target: Destination; itemName?: string };

@customElement("pl-authenticator-approval")
class AuthenticatorDialog extends Dialog<SetupDetails, Selection | undefined> {
    readonly hideApp = true;
    dismissOnTapOutside = false;
    static styles = [...Dialog.styles, credentialStyles];

    @state()
    private _details?: SetupDetails;

    @state()
    private _selectedIndex = 0;

    @query("#account")
    private _account: Select<number>;

    @query("#itemName")
    private _itemName?: Input;

    async show(details: SetupDetails) {
        this._details = details;
        this._selectedIndex = 0;
        try {
            return await super.show(details);
        } finally {
            this._details = undefined;
        }
    }

    private _approve() {
        const target = this._details?.choices[this._account.selectedIndex];
        if (!target || !document.hasFocus()) return;
        if (!target.itemId && !this._itemName?.reportValidity()) return;
        this.done({ target, itemName: target.itemId ? undefined : this._itemName?.value.trim() });
    }

    renderContent() {
        if (!this._details) return html``;
        const { origin, account, choices, favicon } = this._details;
        const selected = choices[this._selectedIndex];
        const create = choices.find((choice) => !choice.itemId);
        const options = choices.map(({ itemId, name, description, icon }, index) =>
            itemId ? itemOption(index, name, description, icon, favicon) : createItemOption(index)
        );
        return html`
            ${this.renderHeader($l("Add Authenticator"), "totp")}
            <div class="dialog-body">
                <div class="padded vertical layout dialog-fields">
                    ${credentialPrompt($l("Save authenticator in Padloc?"), origin, account)}
                    <div class="vertical layout">
                        <pl-select
                            id="account"
                            .label=${$l("Save to")}
                            .options=${options}
                            .selectedIndex=${this._selectedIndex}
                            @change=${() => (this._selectedIndex = this._account.selectedIndex)}
                        ></pl-select>
                        ${create ? newItemFields(selected === create, create.name) : nothing}
                    </div>
                    ${selected?.shared
                        ? html`<div class="small horizontally-margined">
                              ${$l("Everyone with access to this shared vault will be able to generate codes.")}
                          </div>`
                        : nothing}
                </div>
            </div>
            <footer class="dialog-actions vertical spacing layout">
                <pl-button id="approve" class="primary" @click=${this._approve}>${$l("Add Authenticator")}</pl-button>
                <pl-button id="cancel" class="transparent" @click=${() => this.dismiss()}>${$l("Cancel")}</pl-button>
            </footer>
        `;
    }
}

async function choose(tab: Tabs.Tab, details: SetupDetails, expires: number) {
    const dialog = getDialog("pl-authenticator-approval") as AuthenticatorDialog;
    const cancel = () => dialog.dismiss();
    const changed = (id: number, info: Tabs.OnUpdatedChangeInfoType) => {
        if (id === tab.id && (info.url || info.status === "loading")) cancel();
    };
    const switched = (info: Tabs.OnActivatedActiveInfoType) => {
        if (info.windowId === tab.windowId && info.tabId !== tab.id) cancel();
    };
    browser.tabs.onActivated.addListener(switched);
    browser.tabs.onUpdated.addListener(changed);
    document.addEventListener("visibilitychange", cancel);
    const timer = window.setTimeout(cancel, Math.max(0, expires - Date.now()));
    try {
        return await dialog.show(details);
    } finally {
        clearTimeout(timer);
        browser.tabs.onActivated.removeListener(switched);
        browser.tabs.onUpdated.removeListener(changed);
        document.removeEventListener("visibilitychange", cancel);
        await dialog.updateComplete;
    }
}

export async function offerSetup(app: App, tab: Tabs.Tab, unlockId: string, current: () => boolean) {
    const { id, url } = tab;
    const origin = url && pickerOrigin(url);
    if (id === undefined || !origin || !current() || Dialog.openDialogs.size) return;
    const send = (type: string, token?: string) =>
        browser.tabs.sendMessage(id, { type, url, token }, { frameId: 0 }).catch(() => undefined);
    const request = (await send("readTotpSetup")) as TotpSetup | undefined;
    if (!request || !current()) return;
    const { token, expires, value, manual } = request;
    const valid = async () => {
        const [active] = await browser.tabs.query({ currentWindow: true, active: true });
        return (
            active?.id === id &&
            active.windowId === tab.windowId &&
            active.url === url &&
            (await browser.runtime.sendMessage({ type: "validateUnlock", unlockId })) === true &&
            Date.now() < expires &&
            current() &&
            !document.hidden
        );
    };
    const warn = (message: string) => {
        if (current() && !Dialog.openDialogs.size)
            void alert(message, { title: $l("Add Authenticator"), type: "warning" });
    };
    try {
        const parsed = parseSetup(await decode(value).catch(() => ""), manual, origin);
        if (!(await valid()) || Dialog.openDialogs.size) return;
        if (!parsed)
            return warn(
                $l(
                    "Padloc couldn’t read a supported setup key. Check that the authenticator uses SHA-1 and six digits every 30 seconds."
                )
            );
        const choices = destinations(app, origin, parsed.account);
        if (!choices.length) return warn($l("No editable vault is available for this authenticator."));
        const selection = await choose(
            tab,
            { origin, account: parsed.account, choices, favicon: app.settings.favicons ? tab.favIconUrl : undefined },
            expires
        );
        if (!selection || !current()) return;
        const { target, itemName } = selection;
        if (target.shared) {
            const vault = await app.syncVault({ id: target.vaultId });
            if (!vault || vault.error) return warn($l("Could not refresh the shared vault. Try again."));
        }
        if (!(await valid()) || (await send("confirmTotpSetup", token)) !== true || !current() || !document.hasFocus())
            return warn($l("The page or item changed. Start setup again."));
        const saved = await saveSetup(app, origin, parsed.secret, target, itemName);
        if (!saved) return warn($l("The page or item changed. Start setup again."));
        await browser.runtime.sendMessage({ type: "state-changed" });
        if (current()) return saved;
    } catch {
        warn($l("Could not confirm the authenticator was saved. Check your vault before trying again."));
    }
}
