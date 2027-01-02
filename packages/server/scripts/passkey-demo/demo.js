const passkey = document.querySelector("#passkey");
const register = document.querySelector("#register");
const saved = document.querySelector("#saved");
const status = document.querySelector("#status");
const field = document.querySelector("#username");
const signin = document.querySelector("#signin");
const restart = document.querySelector("#restart");
const password = document.querySelector("#password");
const filled = document.querySelector("#filled");
const testCode = document.querySelector("#test-code");
const codeForm = document.querySelector("#verify-code");
const code = document.querySelector("#code");
const codeResult = document.querySelector("#code-result");
const copyKey = document.querySelector("#copy-key");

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
function codeStep(active) {
    signin.hidden = document.querySelector("#setup-login").hidden = active;
    codeForm.hidden = document.querySelector("#setup-code").hidden = !active;
    document.querySelector("#heading").textContent = active ? "Verify your code" : "Sign in";
    codeForm.reset();
    show(codeResult, "");
    copyKey.textContent = "Copy test key";
}

copyKey.onclick = async () => {
    try {
        await navigator.clipboard.writeText(document.querySelector("#test-key").textContent.trim());
        copyKey.textContent = "Test key copied";
    } catch {
        copyKey.textContent = "Select the key above to copy it";
    }
};

// Verify locally with the public test key (Base32 of these 20 ASCII bytes).
// This exercise never establishes a session or sends a code to the server.
async function demoCode(time) {
    const secret = new TextEncoder().encode("12345678901234567890");
    const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    const counter = new DataView(new ArrayBuffer(8));
    counter.setBigUint64(0, BigInt(Math.floor(time / 30000)));
    const digest = new DataView(await crypto.subtle.sign("HMAC", key, counter));
    const value = digest.getUint32(digest.getUint8(19) & 15) & 0x7fffffff;
    return String(value % 1000000).padStart(6, "0");
}

code.addEventListener("input", () => show(codeResult, ""));
codeForm.onsubmit = async (event) => {
    event.preventDefault();
    const entered = code.value;
    if (codeForm.hidden || !/^[0-9]{6}$/.test(entered)) return;
    const expected = await demoCode(Date.now());
    if (codeForm.hidden || code.value !== entered) return;
    if (entered === expected) show(codeResult, "Code verified on this device.", "success");
    else show(codeResult, "Incorrect or expired code. Fill a fresh code and try again.", "error");
};

testCode.onclick = () => {
    reset();
    clearFields();
    codeStep(true);
    document.querySelector("#setup-title").focus();
};
document.querySelector("#back").onclick = () => start();

function reset() {
    current?.abort();
    current = undefined;
    register.disabled = false;
    passkey.disabled = field.disabled = password.disabled = true;
    restart.hidden = true;
    codeStep(false);
    testCode.disabled = false;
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
            register.disabled = testCode.disabled = true;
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
        register.disabled = testCode.disabled = passkey.disabled = field.disabled = password.disabled = true;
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
            register.disabled = testCode.disabled = false;
            restart.hidden = false;
        }
    }
}

passkey.onclick = () => start("required");
register.onclick = async () => {
    reset();
    clearFields();
    register.disabled = testCode.disabled = true;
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
