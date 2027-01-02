export type FillKey = "field" | "login";

export function fillKey(event: KeyboardEvent): FillKey | undefined {
    if (
        event.isTrusted &&
        event.key === "Enter" &&
        event.cancelable &&
        !event.isComposing &&
        !event.defaultPrevented &&
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.getModifierState("AltGraph")
    )
        return event.shiftKey ? "login" : "field";
}

export function keyHint(key: FillKey) {
    const mac = /Mac/.test(navigator.platform);
    return key === "field" ? (mac ? "⌥↵" : "Alt+↵") : mac ? "⌥⇧↵" : "Alt+⇧+↵";
}
