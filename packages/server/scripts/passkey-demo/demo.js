const passkey = document.querySelector("#passkey");
const register = document.querySelector("#register");
const saved = document.querySelector("#saved");
const status = document.querySelector("#status");
const field = document.querySelector("#username");
const signin = document.querySelector("#signin");
const restart = document.querySelector("#restart");
const password = document.querySelector("#password");
const filled = document.querySelector("#filled");

// Passwords are for testing autofill only. Neither input has a name, so
// even a native form submission would serialize neither value.
signin.addEventListener("submit", (event) => event.preventDefault());
function clearFields() {
    signin.reset();
    show(filled, "");
}
document.querySelector("#clear").onclick = clearFields;
signin.addEventListener("input", () => {
    show(filled, field.value && password.value ? "Both fields filled. Password not submitted." : "", "success");
});

async function post(path, body = {}, signal) {
    const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
    });
    if (!response.ok) throw new Error("Verification failed");
    return response.json();
}

function show(output, message, style = "") {
    output.textContent = message;
    output.className = style;
}

let current;
function reset() {
    current?.abort();
    current = undefined;
    register.disabled = false;
    passkey.disabled = field.disabled = password.disabled = true;
    restart.hidden = true;
    signin.hidden = false;
    show(status, "");
}

async function start(mediation = "conditional", cancelled = false) {
    // Replace the outstanding conditional request before asking for a fresh
    // challenge. Only the active request may change the UI or verify a result.
    reset();
    const explicit = mediation === "required";
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    let timer;
    try {
        if (explicit) {
            register.disabled = true;
            show(status, "Waiting for a passkey…");
        }
        const { empty, id, publicKey } = await post("/signin", {}, signal);
        if (signal.aborted) return;
        if (empty) {
            field.disabled = password.disabled = false;
            show(status, "Create a passkey to test passkey sign-in.");
            restart.textContent = "Check again";
            return;
        }
        const pending = navigator.credentials.get({
            publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey),
            mediation,
            signal,
        });
        if (!explicit) {
            timer = setTimeout(() => {
                controller.abort();
                show(status, "Passkey request expired. Start a new sign-in.");
                restart.textContent = "Try again";
                restart.hidden = false;
            }, 290000);
            passkey.disabled = field.disabled = password.disabled = false;
            show(status, cancelled ? "Sign-in cancelled. Autofill is ready again." : "Ready for passkey autofill");
        }
        const credential = await pending;
        if (signal.aborted) return;
        clearTimeout(timer);
        register.disabled = passkey.disabled = field.disabled = password.disabled = true;
        clearFields();
        show(status, "Verifying signature…");
        const result = await post("/verify", { id, response: credential.toJSON() }, signal);
        if (signal.aborted) return;
        signin.hidden = true;
        show(status, "Signature verified. Signed in as " + result.name + ".", "success");
        restart.textContent = "Sign out and try again";
    } catch (error) {
        if (signal.aborted) return;
        if (explicit && error.name === "NotAllowedError") return start("conditional", true);
        passkey.disabled = field.disabled = password.disabled = false;
        show(status, "Sign-in didn’t complete. Use a passkey created on this server since its last restart.", "error");
        restart.textContent = "Try again";
    } finally {
        clearTimeout(timer);
        if (!signal.aborted) {
            register.disabled = false;
            restart.hidden = false;
        }
    }
}

passkey.onclick = () => start("required");
register.onclick = async () => {
    reset();
    clearFields();
    register.disabled = true;
    show(saved, "Save the passkey in Padloc to continue.");
    try {
        const { id, publicKey } = await post("/register");
        const credential = await navigator.credentials.create({
            publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(publicKey),
        });
        const result = await post("/verify", { id, response: credential.toJSON() });
        show(saved, "Registered " + result.name, "success");
        register.textContent = "Create another passkey";
    } catch {
        show(saved, "Registration didn’t complete. Check that the local vault is unlocked and try again.", "error");
    } finally {
        register.disabled = false;
        start();
    }
};
restart.onclick = () => start();
window.addEventListener("pagehide", () => {
    reset();
    clearFields();
});
window.addEventListener("pageshow", () => start());
