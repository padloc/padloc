import { strict as assert } from "assert";
import { JSDOM } from "jsdom";
import { StartupUnlock } from "@padloc/app/src/lib/startup-unlock";
import { supportsExtensionBiometrics, waitForPopupFocus } from "../src/lib/biometric";

describe("extension biometric controls", () => {
    it("enables Chromium controls independently of Firefox metadata", () => {
        assert.ok(supportsExtensionBiometrics("chromium", "", ""));
    });
    it("enables Firefox controls only on 150+ with a stable add-on ID", () => {
        assert.ok(supportsExtensionBiometrics("firefox", "150.0", "test@example.com"));
        assert.ok(supportsExtensionBiometrics("firefox", "159.0", "test@example.com"));
        assert.ok(supportsExtensionBiometrics("firefox", "151.0a1", "test@example.com"));
        assert.equal(supportsExtensionBiometrics("firefox", "149.0", "test@example.com"), false);
        assert.equal(supportsExtensionBiometrics("firefox", "150.0", ""), false);
        assert.equal(supportsExtensionBiometrics("firefox", "unknown", "test@example.com"), false);
    });
    it("does not enable unvalidated browser targets", () => {
        assert.equal(supportsExtensionBiometrics("safari", "150.0", "test@example.com"), false);
        assert.equal(supportsExtensionBiometrics(undefined, "", ""), false);
    });
});

describe("automatic biometric unlock", () => {
    const supported = Promise.resolve(true);

    function launch(focused = true) {
        const view = new JSDOM("", { pretendToBeVisual: true }).window;
        view.document.hasFocus = () => focused;
        return view as unknown as Window & typeof globalThis;
    }

    it("prompts once on launch, even when the initial route is already in history", async () => {
        const view = launch();
        const startup = new StartupUnlock(Promise.resolve(true));
        assert.ok(view.history.length);
        assert.equal(await startup.tryOnce(view, supported), true);
        view.dispatchEvent(new view.Event("focus"));
        assert.equal(await startup.tryOnce(view, supported), false);
    });

    it("waits for session restoration and won't prompt after a subsequent lock", async () => {
        const view = launch();
        let finish!: (locked: boolean) => void;
        const startup = new StartupUnlock(new Promise((resolve) => (finish = resolve)));
        const pending = startup.tryOnce(view, supported);
        finish(false);
        assert.equal(await pending, false);
        assert.equal(await startup.tryOnce(view, supported), false);
    });

    it("does not revive a pending prompt after a lock, blur, hide or user interaction", async () => {
        for (const reason of ["lock", "blur", "visibilitychange", "keydown", "pointerdown"]) {
            const view = launch();
            const startup = new StartupUnlock(Promise.resolve(true));
            const pending = startup.tryOnce(view, supported);
            if (reason === "lock") startup.cancel();
            else (reason === "visibilitychange" ? view.document : view).dispatchEvent(new view.Event(reason));
            assert.equal(await pending, false, reason);
            assert.equal(await startup.tryOnce(view, supported), false, reason);
        }
    });

    it("only waits for late focus when the popup opts in", async () => {
        const popup = launch(false);
        const sidebar = launch(false);
        const startup = new StartupUnlock(Promise.resolve(true));
        const popupStartup = new StartupUnlock(Promise.resolve(true));
        popupStartup.waitForFocus = waitForPopupFocus;
        const late = popupStartup.tryOnce(popup, supported);
        const background = startup.tryOnce(sidebar, supported);
        popup.document.hasFocus = () => true;
        sidebar.document.hasFocus = () => true;
        assert.equal(await late, true);
        assert.equal(await background, false);
        assert.equal(await startup.tryOnce(sidebar, supported), false);
    });

    it("cancels the popup wait on user interaction even if focus arrives", async () => {
        const popup = launch(false);
        const startup = new StartupUnlock(Promise.resolve(true));
        startup.waitForFocus = waitForPopupFocus;
        const pending = startup.tryOnce(popup, supported);
        popup.dispatchEvent(new popup.Event("pointerdown"));
        popup.document.hasFocus = () => true;
        assert.equal(await pending, false);
        assert.equal(await startup.tryOnce(popup, supported), false);
    });
});
