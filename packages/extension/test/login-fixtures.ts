import type { Detection } from "../src/autofill/dom";

type Outcome = Extract<Detection, { step: string }>["step"] | Extract<Detection, { reason: string }>["reason"];

const pair = '<input autocomplete="username"><input type="password" autocomplete="current-password">';
const address = '<input type="email">';
const next = "<button>Continue</button>";
const heading = "<h1>Sign in</h1>";
const form = (fields: string, attributes = "") => "<form " + attributes + ">" + fields + "</form>";
const emailStep = (extra = "") => "<main>" + heading + form(address + extra + next) + "</main>";

// Small, synthetic versions of common sign-in patterns. Each has one candidate
// group. Expectations cover recognition and eligibility, independent of layout.
export const loginFixtures: [name: string, html: string, expected: Outcome][] = [
    ["explicit pair", form(pair), "login"],
    ["explicit pair with a hidden honeypot", form(pair + "<input hidden>"), "login"],
    ["two controls without a form", "<div>" + pair + "</div>", "login"],
    ["sectioned username", form('<input autocomplete="section-a username webauthn">'), "username"],
    ["password step", form('<input type="password" autocomplete="current-password">'), "password"],
    ["code step", form('<input type="tel" autocomplete="one-time-code">'), "totp"],
    ["email without intent", form(address), "no-login-evidence"],
    ["nearby login heading", emailStep(), "email"],
    ["status output", emailStep("<output>Ready</output>"), "email"],
    ["editable output", emailStep("<output contenteditable></output>"), "extra-control"],
    ["competing selector", emailStep("<select></select>"), "extra-control"],
    ["collapsed later step", emailStep('<input type="password" autocomplete="current-password" hidden>'), "email"],
    ["unmarked hidden password", emailStep('<input type="password" name="_notUsed" hidden>'), "unconfirmed-helper"],
    [
        "unconfirmed mixed identifier",
        form('<input name="login" placeholder="Email or username">' + next),
        "no-login-evidence",
    ],
    ["registration", form('<input><input type="password"><button>Register</button>'), "other-purpose"],
    ["new password", form('<input><input type="password" autocomplete="new-password">'), "new-password"],
    ["hidden new password", emailStep('<input type="password" autocomplete="new-password" hidden>'), "new-password"],
    [
        "alternative submit destination",
        form('<input><input type="password"><button formaction="https://other.example">Login</button>'),
        "unsafe-destination",
    ],
    ["subdomain destination", form(pair, 'action="https://login.example.com"'), "unsafe-destination"],
    ["script destination", form(pair, 'action="javascript:void(0)"'), "unsafe-destination"],
    ["second password", form('<input><input type="password"><input type="password">'), "ambiguous-fields"],
    ["competing code", form(pair + '<input autocomplete="one-time-code" hidden>'), "ambiguous-fields"],
    [
        "unmarked first field and hidden control",
        form('<input><input type="password" autocomplete="current-password"><input hidden>'),
        "ambiguous-fields",
    ],
    [
        "unmarked password and hidden control",
        form('<input autocomplete="username"><input type="password"><input hidden>'),
        "ambiguous-fields",
    ],
    ["disabled password", form('<input><input type="password" disabled>'), "unavailable-field"],
    ["invisible password", form('<input><input type="password" style="visibility:hidden">'), "not-visible"],
    ["payment field", form('<input autocomplete="cc-number"><input type="password">'), "role-mismatch"],
    ["over budget", form("<input>".repeat(201)), "scan-limit"],
];

export const emailFirstFixtures = [
    [
        "<h2>Log in to your account</h2>",
        '<label>Email Address<input name="username" autocomplete="email"></label>',
        "Next",
    ],
    [
        "<h1>Log in to Example</h1>",
        '<label>Email or username<input name="username" autocomplete="email"></label>',
        "Continue",
    ],
    ["<h1>Sign in</h1>", '<input name="email" type="email" autocomplete="email">', "Continue with Email"],
    ["<p>Sign in</p>", '<input type="email" id="username">', "Continue"],
    [
        "<h1>Enter your email address to continue</h1><p>Log in to Example with your account.</p>",
        '<input type="email" name="email">',
        "Continue",
    ],
    [
        "<h2>Sign in to Example</h2>",
        '<label>Email<input name="email" autocomplete="email"></label>',
        "Continue with email",
    ],
    ["<h2>Log in or sign up</h2>", '<input name="accountName" placeholder="Email or Phone">', "Continue"],
    [
        "<h1>What’s your email address?</h1><a>Back to login</a>",
        '<input type="email" autocomplete="off">',
        "Continue with email",
    ],
];
