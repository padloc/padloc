import { detectLogin, sameTargets, Targets } from "./dom";
import { isPreviewRole } from "../../lib/autofill/protocol";

// Visual hints are observable by the page. Only animate the controls the
// user was offered, without changing their attributes, values or focus.
export class InputHighlight {
    private outlines: Animation[] = [];

    clear() {
        for (const outline of this.outlines) outline.cancel();
        this.outlines = [];
    }

    show(original: Targets, role: unknown, anchor?: HTMLInputElement) {
        this.clear();
        if (!isPreviewRole(role) || document.visibilityState !== "visible") return;
        if (!sameTargets(original, detectLogin(anchor))) return;
        const inputs = role === "login" ? [original.username, original.password] : [original[role]];
        if (!inputs.every((input): input is HTMLInputElement => !!input)) return;
        for (const input of inputs) {
            // Email steps often clip their input tightly inside a styled wrapper.
            const clipped = input.parentElement && getComputedStyle(input.parentElement).overflow !== "visible";
            const ring = { outline: "3px solid #20998c", outlineOffset: clipped ? "-3px" : "2px" };
            this.outlines.push(input.animate([ring, ring], 5000));
        }
    }
}
