// An input in a form-associated custom element has no native input.form.
// Bind it to the outer form for grouping, destination checks and stale writes.
export function fieldForm(input: HTMLInputElement) {
    if (input.form) return input.form;
    const root = input.getRootNode();
    return root instanceof ShadowRoot ? root.host.closest("form") : null;
}

// Shared only while examining a single group synchronously. A fresh scan or
// a write always reads the native form collection again.
export type ControlLists = Map<HTMLFormElement, Element[]>;
export function formControls(form: HTMLFormElement, lists?: ControlLists) {
    const known = lists?.get(form);
    if (known) return known;
    // The native getter avoids controls named "elements". Image submitters
    // are omitted from this collection but can also override method and URL.
    const controls: HTMLFormControlsCollection = Object.getOwnPropertyDescriptor(
        HTMLFormElement.prototype,
        "elements"
    )!.get!.call(form);
    if (controls.length > 200) return;
    const root = form.getRootNode() as Document | ShadowRoot;
    const images = root.querySelectorAll<HTMLInputElement>('input[type="image"]');
    if (images.length > 200) return;
    const all = [...Array.from(controls), ...Array.from(images).filter((image) => image.form === form)];
    lists?.set(form, all);
    return all;
}

// Arbitrary text is a separate manual override and still requires a POST form.
export function isPostForm(input: HTMLInputElement, lists?: ControlLists) {
    const form = input.form;
    if (form?.getAttribute("method")?.toLowerCase() !== "post") return false;
    return !!formControls(form, lists)?.every(
        (el) => !el.hasAttribute("formmethod") || el.getAttribute("formmethod")?.toLowerCase() === "post"
    );
}
