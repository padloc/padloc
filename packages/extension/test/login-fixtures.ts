import type { Detection } from "../src/content/autofill/dom";

type Outcome = Extract<Detection, { step: string }>["step"] | Extract<Detection, { reason: string }>["reason"];

const pair = '<input autocomplete="username"><input type="password" autocomplete="current-password">';
const namedPair = '<input name="username-field"><input type="password" name="password-field">';
const code = '<input autocomplete="one-time-code">';
const hidden = (controls: string) => '<div style="display:none">' + controls + "</div>";
const mirrorUser = '<input type="email" name="_username">';
const mirrorPassword = '<input type="password" name="_password" autocomplete="off">';
const alternate = (mirror = hidden(mirrorUser + mirrorPassword)) =>
    hidden('<input type="tel">') +
    '<input type="email" autocomplete="email"><input type="password" autocomplete="current-password">' +
    mirror +
    "<button>Log in</button>";
const address = '<input type="email">';
const next = "<button>Continue</button>";
const heading = "<h1>Sign in</h1>";
const signIn = "<button>Log in</button>";
const mixed = '<input name="login" aria-label="Email or username">';
const named = '<label>Username<input name="username"></label><button>Next</button>';
const emailLogin = '<input name="email" autocomplete="email webauthn" aria-label="Enter email">';
const concealed = '<input type="password" style="display:none">';
const standalone = '<input type="email" placeholder="Your email"><input type="checkbox"><button>Continue</button>';
const form = (fields: string, attributes = "") => "<form " + attributes + ">" + fields + "</form>";
const emailStep = (extra = "") => "<main>" + heading + form(address + extra + next) + "</main>";

// Small, synthetic versions of common sign-in patterns. Each has one candidate
// group. Expectations cover recognition and eligibility, independent of layout.
export const loginFixtures: [name: string, html: string, expected: Outcome][] = [
    ["explicit pair", form(pair), "login"],
    ["login with an origin parameter", form(pair + signIn, 'action="/hh-login?signupOrigin=nav"'), "login"],
    [
        "registration mode in login query",
        form(pair + signIn, 'action="/login?signupOrigin=nav&amp;mode=signup"'),
        "other-purpose",
    ],
    [
        "registration value in origin parameter",
        form(pair + signIn, 'action="/login?signupOrigin=register"'),
        "other-purpose",
    ],
    ["registration path with metadata", form(pair + signIn, 'action="/signup?signupOrigin=nav"'), "other-purpose"],
    ["metadata with no login submitter", form(pair + next, 'action="/login?signupOrigin=nav"'), "other-purpose"],
    ["metadata with unmarked fields", form(namedPair + signIn, 'action="/login?signupOrigin=nav"'), "other-purpose"],
    [
        "login metadata on another origin",
        form(pair + signIn, 'action="https://other.example/login?signupOrigin=nav"'),
        "unsafe-destination",
    ],
    ["explicit pair with a hidden honeypot", form(pair + "<input hidden>"), "login"],
    ["empty text traps hidden by a parent", form(pair + hidden("<input><input>")), "login"],
    ["later code step", form(pair + hidden("<label>Code" + code + "</label>")), "login"],
    ["explicit pair and hidden code", form(pair + '<input autocomplete="one-time-code" hidden>'), "login"],
    [
        "named pair and later second factor",
        form(namedPair + hidden('<input id="twofactor-field">') + "<button>Log in</button>"),
        "login",
    ],
    ["named pair with explicit code", form(namedPair + hidden(code) + "<button>Sign in</button>"), "login"],
    ["alternative phone and grouped mirrors", form(alternate()), "login"],
    ["two controls without a form", "<div>" + pair + "</div>", "login"],
    ["sectioned username", form('<input autocomplete="section-a username webauthn">'), "username"],
    ["password step", form('<input type="password" autocomplete="current-password">'), "password"],
    ["code step", form('<input type="tel" autocomplete="one-time-code">'), "totp"],
    ["email without intent", form(address), "no-login-evidence"],
    ["nearby login heading", emailStep(), "email"],
    [
        "mixed identifier and sign-in action",
        "<section><h1>Log in to Example</h1>" + form(mixed + signIn) + "</section>",
        "username",
    ],
    ["mixed identifier missing a heading", form(mixed + signIn), "no-login-evidence"],
    ["mixed identifier missing a sign-in action", form(heading + mixed + next), "no-login-evidence"],
    [
        "named username and nearby login heading",
        "<section><h2>Log In</h2><div>" + form(named) + "</div></section>",
        "username",
    ],
    ["username outside login scope", heading + "<section>" + form(named) + "</section>", "no-login-evidence"],
    ["username at registration", form("<h2>Register</h2>" + named), "other-purpose"],
    ["sign-in button with email and a dormant password", form(emailLogin + concealed + signIn), "email"],
    ["unconfirmed email helper", form(emailLogin + concealed + next), "unconfirmed-helper"],
    [
        "conflicting email action",
        form(emailLogin + concealed + signIn + '<button type="button">Sign up</button>'),
        "unconfirmed-helper",
    ],
    [
        "registration with a dormant password",
        form("<h1>Sign up</h1>" + emailLogin + concealed + signIn),
        "other-purpose",
    ],
    ["standalone address with checkbox", "<main><h2>Sign in with email</h2>" + standalone + "</main>", "email"],
    ["standalone address with generic heading", "<main>" + heading + standalone + "</main>", "no-login-evidence"],
    [
        "standalone address and external checkbox",
        "<main><h2>Sign in with email</h2>" +
            standalone.replace('type="checkbox"', 'type="checkbox" form="other"') +
            "</main>",
        "no-login-evidence",
    ],
    [
        "shared form with explicit login",
        form(pair + '<input type="submit" value="Sign in">', 'id="SignupSignin"'),
        "login",
    ],
    ["shared form without login action", form(pair + next, 'id="SignupSignin"'), "other-purpose"],
    [
        "shared form with a registration heading",
        form("<h1>Create an account</h1>" + pair + "<button>Sign in</button>", 'id="SignupSignin"'),
        "other-purpose",
    ],
    ["shared registration form", form(pair + "<button>Sign up</button>", 'id="SignupSignin"'), "other-purpose"],
    [
        "shared form with conflicting submitters",
        form(pair + "<button>Sign in</button><button>Register</button>", 'id="SignupSignin"'),
        "other-purpose",
    ],
    [
        "registration destination",
        form(pair + "<button>Sign in</button>", 'id="SignupSignin" action="/register"'),
        "other-purpose",
    ],
    ["registration id", form(pair + "<button>Sign in</button>", 'id="Signup"'), "other-purpose"],
    [
        "email alongside login with SSO",
        form(address + "<button>Continue with email</button><button>Log in with SSO</button>"),
        "email",
    ],
    [
        "email alongside registration with SSO",
        form(address + "<button>Continue with email</button><button>Sign up with SSO</button>"),
        "no-login-evidence",
    ],
    [
        "joint step with a non-navigating action",
        form("<p>Sign up or log in</p>" + address + '<a role="button">Continue with email</a>'),
        "email",
    ],
    [
        "navigation link is not a form action",
        form("<p>Sign up or log in</p>" + address + '<a role="button" href="/other">Continue with email</a>'),
        "no-login-evidence",
    ],
    ["status output", emailStep("<output>Ready</output>"), "email"],
    ["editable output", emailStep("<output contenteditable></output>"), "extra-control"],
    ["competing selector", emailStep("<select></select>"), "extra-control"],
    ["collapsed later step", emailStep('<input type="password" autocomplete="current-password" hidden>'), "email"],
    ["unmarked hidden password", emailStep('<input type="password" name="_notUsed" hidden>'), "email"],
    ["anonymous hidden password", emailStep('<input type="password" style="display:none">'), "email"],
    ["no prompt for hidden password", form(address + '<input type="password" hidden>'), "unconfirmed-helper"],
    ["country selector", emailStep('<select name="countryCode"></select>'), "email"],
    ["language selector", emailStep('<select autocomplete="language"></select>'), "email"],
    ["multiple selection", emailStep('<select name="country" multiple></select>'), "extra-control"],
    ["account selector", emailStep('<select name="account"></select>'), "extra-control"],
    [
        "conflicting selector hint",
        emailStep('<select name="country" autocomplete="cc-type"></select>'),
        "extra-control",
    ],
    [
        "selector destination",
        emailStep('<select name="country" formaction="https://other.example"></select>'),
        "unsafe-destination",
    ],
    [
        "unconfirmed mixed identifier",
        form('<input name="login" placeholder="Email or username">' + next),
        "no-login-evidence",
    ],
    ["registration", form('<input><input type="password"><button>Register</button>'), "other-purpose"],
    ["registration-only email", form("<h1>Sign up</h1>" + address + next), "other-purpose"],
    [
        "separate registration control",
        form("<h1>Sign up or log in</h1>" + address + next + "<button>Register</button>"),
        "no-login-evidence",
    ],
    ["joint checkout", form("<h1>Sign up or log in for checkout</h1>" + address + next), "other-purpose"],
    [
        "joint steps require an address",
        form('<h1>Sign up or log in</h1><input name="username" placeholder="Username">' + next),
        "other-purpose",
    ],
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
    ["competing code", form(pair + code), "ambiguous-fields"],
    ["hidden payment control", form(pair + hidden('<input autocomplete="cc-number">')), "ambiguous-fields"],
    ["hidden reset control", form(pair + hidden('<input name="reset">')), "other-purpose"],
    ["unrelated hidden control", form(pair + hidden('<input name="billing">')), "other-purpose"],
    ["hidden registration label", form(pair + hidden("<label>Sign up<input></label>")), "other-purpose"],
    [
        "hidden new password alongside login",
        form(pair + hidden('<input type="password" autocomplete="new-password">')),
        "new-password",
    ],
    [
        "hidden submit override",
        form(pair + hidden(code + '<button formaction="https://other.example">Next</button>')),
        "unsafe-destination",
    ],
    ["hidden control with data", form(pair + hidden('<input value="already set">')), "ambiguous-fields"],
    [
        "unmarked pair and later code without a login action",
        form(namedPair + hidden('<input name="otp">')),
        "ambiguous-fields",
    ],
    ["live newsletter alongside hidden fields", form(pair + hidden(code) + address), "ambiguous-fields"],
    [
        "mirrors in separate containers",
        form(alternate(hidden(mirrorUser) + hidden(mirrorPassword))),
        "ambiguous-fields",
    ],
    [
        "extra control outside native form",
        form(pair, 'id="login"') + hidden('<input form="login">'),
        "ambiguous-fields",
    ],
    [
        "hidden extra and hidden password cannot authorize a username",
        form(
            '<input autocomplete="username">' + hidden('<input type="password" autocomplete="current-password">' + code)
        ),
        "ambiguous-fields",
    ],
    [
        "unavailable pair member with hidden extra",
        form(pair.replace('type="password"', 'type="password" disabled') + hidden(code)),
        "unavailable-field",
    ],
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
    ["<h1>Enter your email to sign in or create an account</h1>", address, "Continue"],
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
