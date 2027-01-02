import { Field, FieldType } from "@padloc/core/src/item";
import type { TOTPElement } from "../elements/totp";

// Drag data must be set synchronously. A missing or still-loading code
// must never fall back to exporting the reusable authenticator secret.
export function startFieldDrag(event: DragEvent, field: Field | undefined) {
    const target = event.currentTarget as HTMLElement | null;
    if (!target || !event.dataTransfer || !field || event.defaultPrevented) {
        event.preventDefault();
        return;
    }

    if (field.type === FieldType.Totp) {
        const totp =
            target.querySelector<TOTPElement>("pl-totp") ?? target.shadowRoot?.querySelector<TOTPElement>("pl-totp");
        const code = totp?.currentToken;
        if (!code || !/^\d{6}$/.test(code) || totp.secret !== field.value) {
            event.preventDefault();
            return;
        }
        event.dataTransfer.setData("text/plain", code);
    } else {
        event.dataTransfer.setData("text/plain", field.value);
    }
    target.classList.add("dragging");
    target.addEventListener("dragend", () => target.classList.remove("dragging"), { once: true });
}
