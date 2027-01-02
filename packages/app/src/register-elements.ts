import { App } from "./elements/app";
import { AttachmentDialog } from "./elements/attachment-dialog";
import { CreateItemDialog } from "./elements/create-item-dialog";
import { FieldElement } from "./elements/field";
import { ItemView } from "./elements/item-view";
import { ItemsView } from "./elements/items";
import { ItemsList, VaultItemListItem } from "./elements/items-list";
import { Menu } from "./elements/menu";
import { Settings } from "./elements/settings";
import { Start } from "./elements/start";

// Register replaceable components here so other clients can use their own subclasses.
customElements.define("pl-attachment-dialog", AttachmentDialog);
customElements.define("pl-create-item-dialog", CreateItemDialog);
customElements.define("pl-field", FieldElement);
customElements.define("pl-item-view", ItemView);
customElements.define("pl-vault-item-list-item", VaultItemListItem);
customElements.define("pl-items-list", ItemsList);
customElements.define("pl-items", ItemsView);
customElements.define("pl-menu", Menu);
customElements.define("pl-settings", Settings);
customElements.define("pl-start", Start);
customElements.define("pl-app", App);
