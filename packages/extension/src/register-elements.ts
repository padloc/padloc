import { ExtensionApp } from "./elements/app";
import { ExtensionAttachmentDialog, ExtensionCreateItemDialog, ExtensionItemsView } from "./elements/item-elements";
import { ExtensionField, ExtensionItemView } from "./elements/item-view";
import { ExtensionItemsList, ExtensionVaultItemListItem } from "./elements/items-list";
import { ExtensionMenu } from "./elements/menu";
import { ExtensionSettingsView } from "./elements/settings";
import { ExtensionStart } from "./elements/start";

// Mirror the tags in @padloc/app/src/register-elements with the extension's subclasses.
customElements.define("pl-attachment-dialog", ExtensionAttachmentDialog);
customElements.define("pl-create-item-dialog", ExtensionCreateItemDialog);
customElements.define("pl-field", ExtensionField);
customElements.define("pl-item-view", ExtensionItemView);
customElements.define("pl-vault-item-list-item", ExtensionVaultItemListItem);
customElements.define("pl-items-list", ExtensionItemsList);
customElements.define("pl-items", ExtensionItemsView);
customElements.define("pl-menu", ExtensionMenu);
customElements.define("pl-settings", ExtensionSettingsView);
customElements.define("pl-start", ExtensionStart);
customElements.define("pl-app", ExtensionApp);
