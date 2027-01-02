# @padloc/extension

The Padloc browser extension uses Manifest V3. Build it from the
[Padloc monorepo](../../README.md) with the repository's Node.js/npm versions
and run `npm ci` at the repository root before building.

## Build instructions

All commands below run from the repository root.

### Chromium

Chrome/Edge 127 or newer:

```sh
PL_SERVER_URL=https://api.example.com \
PL_WEB_EXTENSION_WEBAUTHN_RP_ID=vault.example.com \
npm run web-extension:build
```

Load `packages/extension/dist` as an unpacked extension in
`chrome://extensions`. Retain the extension's signing key and ID when
distributing updates.

Chromium builds include the inline picker by default. In **Settings → Extension
→ Auto-Fill Button**, choose **Hide Button**, **Expand on Click** or **Expand on
Focus** (default). Both expansion modes show the icon on recognized inputs, even
before focus. Sites can trigger focus and observe the frame's presence. Only the
extension frame receives matching item and field names and passkey account
labels. With favicons enabled, expanding the picker may request the current
hostname's icon from DuckDuckGo.

The eye icon opens the selected item's details in the preferred view. When there
is no **Fill Login** action, **Open In Padloc** does the same. For an item that
supports both methods, the dropdown lists the passkey and password separately.
Without a compatible item, **Create Item** opens the new item dialog and
**Browse Items** opens all vaults. When locked, the picker offers **Unlock
Padloc** regardless of saved matches. Filling requires a click or keyboard
shortcut. If the picker cannot fit or verify visibility, use the toolbar. To
build without the picker, set `PL_EXTENSION_INLINE_PICKER=0` for both the build
and the worker tests.

### Form recognition

Keep site heuristics in `src/content/autofill/detection/`. Its public entry
point observes a single group of controls and proposes a sign-in step. The DOM
scanner owns the scan limits, field grouping, destination and visibility checks.
The writer rechecks the selected controls and original values before each write.
A recognition result alone cannot authorize a fill.

Run the detector fixtures and mutation checks from the extension directory with
`npm run test:detection`.

### Diagnosing sign-in forms

For local development, set `PL_EXTENSION_AUTOFILL_DEBUG=1` and a loopback
`PL_SERVER_URL` when building. In the page's DevTools console, select Padloc's
content script context for the relevant frame and run
`padlocAutofillDiagnostics()`. Each call reports the current selection and
candidate groups in scan order. For example, `ambiguous-fields` means a group
was rejected, while `no-room-for-icon` means Padloc recognized the field but
couldn't place the button. `not-mounted` means there is no launcher for the
field, which can happen when the button is disabled or requires focus.

The snapshot contains only status codes. It stays in the isolated script and
doesn't write to the page, log automatically or contact the extension worker.
Diagnostics are off by default.

### Harbor test site

Harbor is a standalone WebAuthn and TOTP test server. Its HTTP autofill policy
lives in `test/harbor/` and requires an explicit Chromium development build with
a loopback Padloc API. Enabling the inline picker alone leaves HTTP autofill
disabled. For example, with a test API on port 3218, run

```sh
PL_SERVER_URL=http://127.0.0.1:3218 PL_EXTENSION_HARBOR=1 npm run web-extension:build
node packages/server/scripts/passkey-demo/server.mjs
```

Use `PL_EXTENSION_HARBOR=1` when running the worker tests against this build.

Load the unpacked test build and open [Harbor](http://localhost:3219/). Unlock
the test vault and choose **Create passkey**. Save it in Padloc. Choose **Sign
in with passkey** to start a site-initiated WebAuthn request in the extension
popup, or focus **Email address** and choose **Use Passkey** to test conditional
autofill. Cancelling the explicit request restores autofill. Create a second
passkey to test switching accounts. The server verifies the assertion and keeps
registrations in memory until it stops. Remove test passkeys from the vault
separately.

To test password autofill alongside the passkey, add one fictional **Password**
field to the Harbor item. Keep the saved username and exact
`http://localhost:3219` URL. Focus **Email address**, choose **Password** in the
picker and click **Fill Login**. While Harbor's passkey request is pending, you
can still choose **Use Passkey** from the email field without clearing the form.
Harbor never submits the password.

Choose **Test one-time code** and copy the public test key into a **One-Time
Password** field on the Harbor item. Fill the code from Padloc, then choose
**Verify code**. Harbor checks the current 30-second code in the browser. **Back
to sign-in** starts a fresh passkey request.

Only the Harbor build allows autofill on the demo's HTTP origin through the
inline picker, sidebar and toolbar popup. It requires the root path and a
same-origin POST form. Login fills require a single username and password. The
separate code step accepts only the public demo key. Another local process could
serve this address if the demo stops. Use only synthetic credentials.

On supported sites, passkey sign-in requires a pending conditional request and a
username input marked for WebAuthn. **Use Passkey** signs in immediately.
Password shortcuts cannot sign in with a passkey. An embedded picker depends on
page layout and visibility checks, so use the toolbar instead on sites you do
not trust.

### Sign-in autofill

In Chrome, Edge and Firefox, **Settings → Extension → Open Padloc In** chooses
**Popup** or **Sidebar** for the toolbar. Changing the setting opens the chosen
view. Switching views from the bottom navigation, wide sidebar menu or lock
screen updates the same browser preference. An explicit switch keeps the current
page and filters in the same window and unlocked session. Save or cancel pending
edits before switching views. Chromium uses the previous inline button
preference (Sidebar by default). Firefox defaults to Popup. Website-initiated
passkey requests still use the approval popup.

Grant the extension access to the site and reload existing tabs. **Current Tab**
opens the active site's suggestions, including an empty list when no items
match. **Vaults & Items** opens all vaults. The current tab list shows fields
even when they are hidden in other lists. Choose **Fill Login** for a pair, or
select an individual field marked **Fill**. Selecting a field replaces only that
input, even if it already contains a value. Choosing **Fill Login** can replace
both inputs. Padloc checks that the original inputs and their values still match
the suggestion before writing. For split sign-ins, choose a field at each step.
Fields without a fill action retain their normal behavior, such as copying a
value or opening a note. Padloc never submits the form.

The sidebar keeps the full Padloc app beside the page and follows the active
tab. When Padloc finds a single sign-in form, you can fill compatible fields
before focusing an input. **Fill Login** is also available for a username and
password pair. If several forms match, focus an input to choose the form.
Focusing either input highlights **Fill Login** when a complete pair is
available. Otherwise, Padloc suggests the matching field. Fields that copy to
the clipboard show **Copy** on hover. Hover or tab to another compatible field
to preview that choice. Use the item title to open the item as usual. When a
site offers conditional passkey autofill on a WebAuthn input, **Use Passkey**
appears beside **Fill Login** for compatible items. Choosing it signs in with
the selected passkey without filling the password.

Changing tabs or navigating invalidates the previous field selection. The
sidebar shares the extension's unlock session. Website focus changes and
suggestion updates do not extend the auto-lock timer. Close the sidebar or lock
Padloc before sharing your screen, since account names and one-time codes stay
visible while the page has focus.

For a full login, store the identifier in a **Username** field and the password
in a **Password** field. If no username has a value, Padloc uses an **Email
Address** field instead. Padloc uses the field type, regardless of its label. An
item with one password and no such identifier offers a password-only fill on a
two-field form and leaves the username untouched. When a recognized username
input on a safe POST form has focus, you can explicitly choose a **Text** field
in the matching list. Padloc never suggests plain text or includes it in a full
login.

In Firefox, Safari and Chromium builds without the inline picker, under
**Settings → Extension → Auto-Fill Button**, choose **Always** for all
recognized visible inputs, **On focus** (default) for the focused input, or
**Never**. Icon visibility is independent of saved accounts and vault lock
state.

In Chromium, **Open In Padloc** and the standalone field icon follow **Open
Padloc In**. Clicking the standalone icon while the sidebar is already open
returns to the site's matching items unless you're editing, selecting multiple
items or using a dialog. Moving between inputs alone leaves your current view in
place. The popup shows fill flags on hover or keyboard focus and also serves as
a fallback if the sidebar cannot open. On Firefox 149 and newer, the icon opens
the popup, where **Open in sidebar** is available.

With the field icon enabled, press **Alt+Enter** (**⌥↵** on Mac) in an empty
sign-in field to fill just that field. Padloc advances to the password or, at
the end of the form, to a single visible submit button when available.
**Alt+Shift+Enter** (**⌥⇧↵**) fills an empty username and password pair. Neither
shortcut submits the form. Tab and Shift+Tab keep their normal behavior.

Keyboard filling requires an unlocked vault and an exact origin match. When
several logins match, shortcuts work only while the inline picker is visible.
The shortcuts appear on the corresponding buttons and apply to the displayed
item. Plain text, one-time codes and passkeys require explicit selection.

**Settings → Extension → Autofill From App → Enable Auto-Fill** controls
username, password and 2FA fills in the popup and sidebar. It is on by default.
When off, fields keep their normal actions, such as copying. The inline menu,
keyboard shortcuts, browser context menu and passkey sign-in remain available.

When enabled, hovering a fillable field briefly outlines its input on the page.
Hover over **Fill Login** at the start of the field list to preview both inputs.
The site can observe this effect and infer that a matching field exists.
Hovering never fills a value or moves focus.

In standard builds, password and code filling requires a top-level HTTPS page
with an exact origin in a saved URL field. A bare host implies HTTPS. Add
multiple URLs for separate sign-in origins. Wildcards and www aliases are for
discovery only. Manual context-menu filling uses the same checks and supports
username, email, password and one-time code fields. A reload, lock or replaced
form requires a fresh selection. Filling from a shared vault requires a
successful vault refresh.

Chromium also supports visible, direct HTTPS login frames. The saved URL must
match the top-level page. For a different origin on the same registrable domain,
click the icon to open Padloc and select a fill in the sidebar or popup. **Allow
Once** covers that selection. **Always Allow** remembers the exact pair of
origins for that item in this browser and enables the inline menu for it. Use
**Settings → Extension → Embedded Sign-In Forms** to clear these approvals.
Passkeys, authenticator setup and manual context-menu fills remain top-level
only.

Padloc verifies that form and submit button destinations use the same HTTPS
origin as the document containing the form. The site controls submission. Padloc
leaves the form's method unchanged, including when a JavaScript login omits it.
If the browser submits a form using GET, named fields can appear in the URL,
browser history and server logs. An email-only step offers only an email
address. The manual **Text** override requires POST without a conflicting submit
button method.

### Website passkey prototype

Build against a local or test Padloc server from the same checkout. Website
passkeys are available on HTTPS sites and HTTP localhost in
[Chromium](#chromium), [Firefox 149+](#firefox), and
[Safari 18+ on macOS](#safari-on-macos). Follow the build instructions for your
browser, grant the extension access to the site you want to test, and reload any
open tabs for that site.

Sign in to a test account and unlock the vault. On a supported website, start
registration of a discoverable passkey using ES256 and no attestation. Under
**Save to**, Padloc lists writable items with a matching username and website
hostname, putting personal matches first. Check the destination before saving.
Choose **Create New Item** to enter a name and select a writable vault, then
choose **Save Passkey**. For a sign-in test, unlock the same account in another
browser or profile and start an explicit passkey sign-in on the site. Approve
each request in the popup. If the vault locks or the unlock session changes
before the request completes, Padloc cancels the request. Dismiss the popup to
cancel, or choose **Use Another Provider** to use the browser's own provider.

If the vault is locked, the toolbar popup shows Padloc's usual unlock screen.
After unlocking, the popup shows matching passkeys and continues the current
request. Credential details stay encrypted until the vault is unlocked.

Under **Settings → Extension → Passkey Verification**, select a verification
method for this browser. Changes require the current device or the master
password. The choice is stored encrypted for the local account and does not
change vault unlock.

-   **Use biometric verification** uses the local device with a master password
    fallback. Chromium and Firefox enroll a separate platform credential and
    store its public key encrypted in the extension. Safari uses macOS device
    authentication directly. Enrollment and verification send no verification
    data to the Padloc server.
-   **Require Master Password** uses the master password locally.
-   **No extra verification** treats the current unlocked session as user
    verification, including when a site requires it. Anyone with access to the
    unlocked vault can approve a sign-in. This mode is opt-in.

The default is **Require Master Password**, even when biometric vault unlock is
enabled. When a site requires verification, an unlock for that request is
sufficient. Otherwise the selected method applies. Preferred or omitted
verification adds no prompt. The verified flag stays clear when verification is
discouraged. Verification does not renew the unlock session.

When the vault is locked, a website sign-in can start biometric unlock once if
the request follows a trusted button click within two seconds and the page still
has user activation. The click can be unrelated to sign-in. Unlocking does not
approve the request. Registration and conditional autofill do not start
automatic vault unlock. Firefox requires an explicit biometric unlock click in
Padloc.

A website-initiated sign-in starts the device check when matching passkeys are
available. Select **Sign In** to approve the chosen account. Selecting a passkey
through autofill already approves that account. The same dialog handles
verification in the originating sidebar or popup, or in the toolbar popup for
the on-page picker. If the device check fails or is canceled, enter the master
password in the drawer or retry with the fingerprint button.

The extension validates the browser origin and constructs WebAuthn client data.
Core signs the supplied client data hash and manages vault access. Registration
completes only after encrypted vault sync confirms the credential.

Anyone with read access to a shared vault can sign in with its passkeys.
Registration requires write access. Item and passkey usage timestamps sync
privately through each member's encrypted account, including for read-only
members. Using a passkey leaves the vault and item history unchanged.

An item can hold multiple passkeys. Edit the item to remove a single passkey,
then save. Removing a passkey from Padloc does not revoke it on the website. Use
an encrypted Padloc export to back it up. On an HTTPS site with an active
conditional WebAuthn request and a username field marked with the trailing
`webauthn` autocomplete token, open Padloc and select **Use passkey**. The
browser's own conditional request stays available until a provider succeeds or
the site cancels. Use another provider for cross-origin frames, parent domain RP
IDs or unsupported WebAuthn options.

Padloc offers registration when the server advertises `passkeys` in
`AuthInfo.serverCapabilities`. Otherwise the browser handles registration. Once
a vault stores a passkey, the server rejects writes from older clients and
Padloc checks cached server capabilities before uploading changes to that vault.

### Firefox

Firefox 128 or newer; biometric unlock requires Firefox 150 or newer and a
stable add-on ID:

```sh
PL_EXTENSION_BROWSER=firefox \
PL_WEB_EXTENSION_FIREFOX_ID=your-existing-addon-id \
PL_SERVER_URL=https://api.example.com \
PL_WEB_EXTENSION_WEBAUTHN_RP_ID=vault.example.com \
npm run web-extension:build
```

Load `packages/extension/dist-firefox/manifest.json` through `about:debugging`.
Use the published add-on ID for updates. Grant host access to the API server and
WebAuthn RP domain. For website passkeys, also grant access to the website and
reload any already open tabs. Firefox 149 or newer is required for Padloc to
open the approval popup automatically. Earlier versions use Firefox’s own
provider.

### Safari on macOS

Safari 16.4 or newer and the full Xcode installation are required. Website
passkeys require Safari 18 or newer for main-world content scripts. Select Xcode
as the active developer directory or set `DEVELOPER_DIR` to its
`Contents/Developer` directory.

```sh
PL_EXTENSION_BROWSER=safari \
PL_SERVER_URL=https://api.example.com \
npm run web-extension:build

PL_APPLE_DEVELOPMENT_TEAM=YOUR_TEAM_ID \
npm run safari:project --workspace @padloc/extension
```

The resource build is written to `packages/extension/dist-safari`. The project
generator creates a macOS app and Safari extension under
`packages/extension/safari`. Open the generated Xcode project, configure signing
for both targets, and run the app. Enable the extension in Safari Settings →
Extensions and grant access to the server and pages where credentials are
filled.

The wrapper is named **Padloc Safari Extension**, with bundle ID
`app.padloc.safari` and extension ID `app.padloc.safari.Extension`. Override
these with `PL_SAFARI_APP_NAME` and `PL_SAFARI_BUNDLE_IDENTIFIER` when
generating the project. The wrapper is independent of the Tauri Padloc
application.

The generator copies web resources, the native handler, and Keychain
entitlements into the project. After rebuilding web resources, copy the contents
of `dist-safari` into the extension target's Resources folder, or regenerate
with `npm run safari:project --workspace @padloc/extension -- --force`.
Regeneration replaces local project customizations, including signing settings.

Touch ID requires a signed extension with an embedded provisioning profile,
application identifier, and its own Keychain access group. Select an Apple
Development identity and development team. Xcode may need to register the
current Mac to create a development profile; authorize registration with the
developer account owner. Unsigned builds cannot exercise the Keychain flow.
Distribution requires the appropriate Apple signing and packaging process.

### Build configuration

| Variable                          | Description                                    | Default                        |
| --------------------------------- | ---------------------------------------------- | ------------------------------ |
| `PL_SERVER_URL`                   | Absolute Padloc API URL                        | `http://0.0.0.0:3000`          |
| `PL_SERVER_PORT`                  | Port when `PL_SERVER_URL` is omitted           | `3000`                         |
| `PL_EXTENSION_BROWSER`            | `chromium`, `firefox`, or `safari`             | `chromium`                     |
| `PL_EXTENSION_INLINE_PICKER`      | Include the inline picker (Chromium only)      | `1` on Chromium, `0` otherwise |
| `PL_WEB_EXTENSION_FIREFOX_ID`     | Stable Firefox add-on ID                       | unset                          |
| `PL_WEB_EXTENSION_WEBAUTHN_RP_ID` | Chromium/Firefox WebAuthn RP host permission   | unset                          |
| `PL_APPLE_DEVELOPMENT_TEAM`       | Signing team for both generated Safari targets | unset                          |

Set `PL_WEB_EXTENSION_WEBAUTHN_RP_ID` to the server's WebAuthn RP ID when it
differs from the API hostname. The server URL determines network permissions and
CSP. The manifest declares top-level content scripts for HTTPS sites and HTTP
localhost. With site access granted, Padloc loads its autofill script, passkey
bridge and WebAuthn wrapper at document start. Chromium injects only the
isolated autofill script into HTTPS subframes and uses `webNavigation` to verify
parent and child document identities before filling. Hiding the button also
disables the on-page shortcuts and authenticator setup prompt. It leaves site
access, WebAuthn and extension-initiated fills available. Chromium exposes only
the blank `inline.html` frame to HTTPS sites, plus HTTP localhost in Harbor test
builds. Builds without the picker expose no extension resources to websites.

## Biometric authentication configuration

Chromium and Firefox use WebAuthn. Configure an HTTPS server (localhost is also
suitable for development) with its RP ID and exact allowed web and extension
origins:

```sh
PL_AUTH_TYPES=email,totp,webauthn_platform
PL_AUTH_WEBAUTHN_RP_ID=vault.example.com
PL_AUTH_WEBAUTHN_RP_NAME=Padloc
PL_AUTH_WEBAUTHN_ORIGINS=https://vault.example.com,chrome-extension://YOUR_EXTENSION_ID
```

Retain other authentication types enabled by the deployment. Safari additionally
requires `public_key` in `PL_AUTH_TYPES`.

`PL_AUTH_WEBAUTHN_ORIGINS` is a comma-separated allowlist. Include the web
origin as well as each trusted Chromium and Firefox extension origin; never use
wildcards or trust an origin supplied by a client. The legacy
`PL_AUTH_WEBAUTHN_ORIGIN` is a fallback only when `ORIGINS` is empty. Restart
the server after changing its configuration.

Chromium's origin uses its extension ID. Keep unpacked development IDs stable or
update the allowlist when they change. Calculate Firefox's WebAuthn origin from
its stable add-on ID:

```sh
node packages/extension/scripts/firefox-webauthn-origin.js your-existing-addon-id
```

Add the printed `moz-extension://...` origin to the allowlist. This derived
origin is distinct from the random UUID in Firefox's extension page URL.

Enroll each browser separately in Settings → Security → Biometric Unlock, then
use the fingerprint button on the unlock screen. Biometric unlock requires
server connectivity. Chromium and Firefox platform verification may use an OS
PIN instead of biometrics.

## Source layout

-   `src/background/` runs the extension worker, including vault access,
    autofill requests and passkeys.
-   `src/content/` runs on websites and contains form detection, field
    interaction and the passkey bridge.
-   `src/controllers/` contains Lit controllers for active-tab suggestions,
    hover previews and the Firefox biometric unlock handoff.
-   `src/pages/` contains the extension entry points and templates for the
    popup, sidebar, inline picker and icon theme document.
-   `src/elements/` defines the extension’s web components. The popup and
    sidebar load `src/register-elements.ts` to register the extension’s
    subclasses under the same tags as the shared app.
-   `src/lib/` holds helpers and shared message types used across these
    contexts.

`webpack.config.js` maps the entry points to the filenames used by the browser
manifests.

## Implementation notes

### Unlock state

Chromium and Safari use service workers; Firefox uses an event page. Background
processes can stop at any time. Unlock keys and deadlines live only in trusted
`storage.session`, never persistent local or synchronized storage. Restarting a
background process preserves the deadline; restarting the browser or reloading
the extension requires unlocking again. Lock, logout, expiry, and account
changes clear the unlock state. Content scripts cannot request unlock keys.

The persistent app snapshot in `storage.local` includes the API session key.
Where the browser supports `setAccessLevel`, the worker and extension UI
restrict both local and session storage to trusted extension contexts before
loading account state. Saved routes omit search terms, tags and authentication
data. Switching between popup and sidebar can transfer the current search once
in memory within the same window and unlock session.

In Firefox’s toolbar popup, select the fingerprint icon to start a device check.
If Firefox dismisses the popup when the system prompt appears, use the master
password or enroll a device from the sidebar.

### Firefox vault unlock handoff

Firefox can close toolbar popups when a WebAuthn prompt opens
([Mozilla bug](https://bugzilla.mozilla.org/show_bug.cgi?id=2026687)).
Enrollment therefore uses a persistent extension tab, and the popup's
fingerprint button opens a compact helper window for authentication. The helper
must gain focus before calling WebAuthn. It publishes the verified unlock state,
closes, and reopens the original toolbar popup. Cancellation or failure returns
to a locked popup.

Handoffs expire after two minutes, are bound to one account and helper tab, and
are invalidated by lock/logout. Chromium authenticates directly inside its
popup. Local unlock enrollments use independent user handles so enrolling one
browser does not replace another browser's passkey. Recorded credential
transports guide the browser toward the enrolled authenticator.

### Safari Touch ID bridge

Safari uses native messaging and the existing public-key authentication protocol
rather than extension WebAuthn. The native handler runs inside the Safari
extension without requiring the wrapper or Tauri app to remain open.

Touch ID releases a 32-byte Keychain secret that decrypts a locally stored
private signing key. That key signs the server's authentication challenge. After
successful authentication, the server releases the separate wrapping key needed
to decrypt the locally stored encrypted master key.

The native secret uses the macOS data-protection Keychain with
`biometryCurrentSet` and `WhenUnlockedThisDeviceOnly`. Changing enrolled
fingerprints requires re-enrollment. Local storage contains an opaque Keychain
handle; Keychain entries are additionally scoped to Safari's profile identifier
on macOS 14 and newer. The extension has its own Keychain access group and does
not share keys with the Tauri app.
