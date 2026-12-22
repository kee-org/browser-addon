# End-to-end tests

These tests load the built Chrome extension into a real Chromium and drive it against a mock
Kee Vault and a local login site. They check the protocol, the read path (gating of DTO v1 and v2,
autofill, popup search, icons, the field icon's popup), the write path (saving and updating from
the popup, with the payloads the extension sends) and a non-English locale, without a real KeePass
or Kee Vault account.

Unit tests live in `src/` (`npm test`). This suite is separate: `npm run test:e2e`, configured by
`vitest.e2e.config.ts`.

## Running

Prerequisites: Node 22.22 or later, and a Chromium or Chrome binary. The suite looks for
`CHROME_PATH`, then `chromium`, `chromium-browser`, `google-chrome`, `google-chrome-stable` and
`/snap/bin/chromium` on `PATH`.

```bash
npm ci
npm run test:e2e:build   # builds the Chrome beta bundle into ./extension, then runs the suite
npm run test:e2e         # runs against an existing ./extension (must be a Chrome build)
```

The suite needs a Chrome build. The Firefox build (`background.scripts`) is rejected with a message
that says how to fix it.

**Behaviour without a browser:** the suite prints why it skipped and exits 0. Set
`E2E_REQUIRE_BROWSER=1` to fail instead. An unusable `CHROME_PATH` counts as "no browser".

**Sandboxed agent environments:** building (`build:prepare` opens a Unix socket through `tsx`) and
launching Chromium (which binds local ports) can be refused by a sandbox. Run those commands with
the sandbox disabled. The snap-packaged Chromium cannot read `/tmp`, so the suite copies the build
into `.testing-web-ext-e2e/` inside the repository and uses a profile directory there too.

### Environment variables

| Variable | Effect |
|---|---|
| `CHROME_PATH` | Browser executable to use. |
| `E2E_REQUIRE_BROWSER=1` | Fail, instead of skipping, when no browser is found. |
| `E2E_HEADED=1` | Show the browser window (headless is the default). |
| `E2E_DEBUG_BROWSER=1` | Pipe the browser's own stderr into the test output. |

### In CI

Do not add this to `.github/workflows` without review. A suggested job for GitHub Actions:

```yaml
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: 'npm'
      - run: npm ci
      - name: Install Chromium
        run: |
          sudo apt-get update
          sudo apt-get install -y chromium-browser || sudo snap install chromium
      - name: Build and run the end-to-end tests
        env:
          E2E_REQUIRE_BROWSER: '1'
        run: npm run test:e2e:build
```

If `chromium-browser` is only a snap stub on the runner, set `CHROME_PATH` to the snap binary
(`/snap/bin/chromium`) instead. Setting `E2E_REQUIRE_BROWSER=1` stops a missing browser from
silently passing the job.

## What runs

Each test file has its own browser, mock Kee Vault and login site. Files run one at a time, because
the ports are fixed (see below).

KeePassRPC must advertise `KPRPC_FEATURE_DTO_V2_R2`, but Kee Vault need not
(`FeatureFlags.requiredEventSession`), so Kee Vault 1 still connects in DTO v1 mode during the Kee Vault 2
rollout. The tests of v1 behaviour (`readV1`, `writeV1`, the v1 case in `gating` and case (b) in `leak`) cover
that. Remove them with `requiredEventSession`. Every other suite uses DTO v2.

| File | Scenarios |
|---|---|
| `tests/gating.e2e.test.ts` | The server advertises `KPRPC_FEATURE_DTO_V2` but not `_R2`: only v1 methods are used (Kee Vault 1). With `_R2` as well: `AllDatabasesAndIcons([false])` and `FindEntries`, and no v1 method. A KPRPCListener signal triggers a refresh. |
| `tests/readV2.e2e.test.ts` | v2 autofill on a login form. Each automation behaviour (fill and submit outcomes). A password-only form. A username found only by its label and `autocomplete`. Popup search keeps `expiryTime` and resolves refId and inline icons. A signal refreshes the popup. |
| `tests/readV1.e2e.test.ts` | Kee Vault 1 style v1 entries with legacy "KeePass username"/"KeePass password" names: autofill, no v2 method, and the popup shows Username/Password (checked in the state and in the value tooltip). The v1 database and entry icons arrive. |
| `tests/expiry.e2e.test.ts` | Entry expiry. Chips for an expired and a soon-expiring entry, and the exact date when expanded. The notice for an expired matched entry: "OK" hides it, and it stays hidden when the popup opens again the same day. Hide mode leaves an expired entry out of search and auto-fill, and remind mode fills it. The Expires select is not shown for a session without the write flag, and is shown with it (default Never for a new entry). A new entry saved with Never sends `expiryTime: ""`. Updating with Keep sends no member and the stored expiry stays; a preset sends its ISO time, which the mock stores. The mode is set through the settings page, as a user does. |
| `tests/entryDatabase.e2e.test.ts` | The database name on an entry card, with DTO v2. With two databases open (Personal and Work), it is not on the collapsed card and is on the expanded one ("Work"). With one database open, the expanded card has no database line. |
| `tests/writeV2.e2e.test.ts` | Save from the popup, DTO v2. A new entry from a login form: string `behaviour`, `valuePath` by role, `page: 1`, `name: null` on the default fields, no `uniqueID`, and no `expiryTime` (this session has no write flag), no icon without a favicon, cleaned matchers, 16-byte field UUIDs. A password-only form (no UserName). A label-only username (a Custom matcher with its label). Updates: the placeholder username and the page 2 "." field are sent back as stored (the raw placeholder, page, placeholder handling and matchers); the DOM-matched "." field keeps its page, placeholder and extra matchers; an edited "." field sends its new value with the rest kept; a deleted field is removed; an update to an entry in the second database uses that database's file name. |
| `tests/writeV1.e2e.test.ts` | Save from the popup, DTO v1 (Kee Vault). AddLogin with FFT types, page -1 and no v2 member. UpdateLogin of a Kee Vault entry. Both pin the released v1 behaviour of sending page-derived display names exactly as the page has them (no normalisation). |
| `tests/testsite.e2e.test.ts` | The regression test site (`testsite/`), started on a free port, with DTO v2. Autofill of the login page, a hidden login (not filled before a click, filled after the click reveals it, and the clipped one never), and a large page. A first two-step page with one `autocomplete=username` field: filled, never auto-submitted (also with the entry or the global setting asking for it), and a plain search box is not a login form. Saves with DTO v2: the login, the registration (the e-mail is the username; a registration with an opaque-named e-mail next to a generic `name` Full name field; a Full name with passwords only is saved without a username), a single-page login retried after a wrong password (the second attempt is offered), the masked password (no asterisks offered), a password change (the new password is submitted), and an update offer after a changed password. Shadow DOM scenarios (flat, nested, a form added to a shadow root later, and a form in a closed details) are covered. Username detection (`src/page/loginFields.ts`): labels in Italian, Russian (placeholder and aria-label) and Japanese on opaque-named fields, a login with no hint at all, and a login-named field with an extra text field before the password, are filled. `it.fails` records one gap: a change form is not recorded as a password change. |
| `tests/multiStep.e2e.test.ts` | Two-step sign-in (`/two-step/*` pages), in both DTO modes. A typed username and a hidden identifier carry to the password step, which fills the entry with that username (two accounts, neither filled without a username). A picked account (field icon, then the popup card) carries over. An unknown username fills nothing. A new account typed over two steps is saved with the username first, and the save view shows where the username came from. A password-only step that changes a password updates the account it was typed for, and leaves the other alone. The popup lists the entry chosen on the first step first, with the "Continuing sign-in" chip. A hidden identifier with no sign-in flow (a fresh tab) is read and picks the entry. The new account's username and password are written with pages 1 and 2 (DTO v2), and with -1 (DTO v1). |
| `tests/signInSteps.e2e.test.ts` | Stored sign-in steps (`/three-step/*` pages, DTO v2). Each step's page fills its own field (customer number, memorable word, password), a memorable-word page opened directly fills only its field, the popup marks the entry "Step 2 of 3", and a page with all three fields fills them all. DTO v1 ignores the pages: the one-field customer page is filled with the customer number, and the password page is filled. |
| `tests/autoSubmitSafety.e2e.test.ts` | Auto-submit with "When Kee chooses a form" on, in both DTO modes. A wrong password on `/retry/login` is submitted once; the re-shown form (`/retry/check`) is filled again with the same password and is not submitted again (one hit after a quiet window). A correct single-step login is still auto-submitted once. The setting is restored afterwards. |
| `tests/tutorial.e2e.test.ts` | The Kee tutorial (`tutorial-kee-pm`, static output), served from `TUTORIAL_SITE_DIR` (default `/home/luckyrat/dev/tutorial-kee-pm/public`), with DTO v2. Baseline for the login forms on steps 1, 3 and 4 (step 4 is a change-password form, whose new-password fields stay empty). Skipped with a message when the folder is missing. Serving code is in `e2e/harness/tutorialSite.ts`. |
| `tests/icons.e2e.test.ts` | Icon references: a standard index resolves from the collection; a reference that never resolves stays empty with no error and one `AllIcons` call for its database; with the database closed (`AllIcons` answers null) it stays empty; a reference added after the list was read resolves with exactly one `AllIcons` call. |
| `tests/settingsSync.e2e.test.ts` | Settings sync with a vault that, like Kee Vault 2, merges and saves on every `UpdateAddonSettings` and signals the save. A new profile sends its settings a few times at most and then stops, including when the vault holds a setting this version does not know. Firefox reports a storage change for every save and Chromium only when a value changed, so the test makes every save a change (`chrome.storage.local.set` in the service worker also writes a counter). **Not covered:** Firefox itself. |
| `tests/locale.e2e.test.ts` | Browser language `de`: the default fields show as "Benutzername" and "Passwort" in the popup's value tooltip. Runs in its own browser. |
| `tests/fieldIconPopup.e2e.test.ts` | Clicking the Kee icon of a matched field opens the browser popup with that frame's matched entries (a real mouse click; the popup is found as the action popup). The entry is listed with its resolved icon, username and title, the first entry has keyboard focus, and the password is not in the popup's markup. A synthetic click dispatched by page script opens nothing. |
| `tests/generatorPopup.e2e.test.ts` | The password generator in the popup. Chosen in the page's context menu: the test right-clicks a field and calls Kee's real `chrome.contextMenus.onClicked` listener (`e2e/harness/menuHooks.ts` adds a hook to the **staged copy** of the background only), then drives the popup that `chrome.action.openPopup()` really opens. Covered: the generator opens with the field's `passwordrules` ("Suitable for" entry, `GeneratePasswordFromProfileWithoutBackup`, as the test's features include `KPRPC_FEATURE_DTO_V2_R2`), Insert and "Also copy" (checked each time), "Insert and copy" puts the password into the right-clicked field and nowhere else and closes the popup, the unticked option says "Insert", and a read-only field or a non-editable click offers Copy only. Back up on use: opening the generator stores no backup, "Insert and copy" stores exactly one `BackupGeneratedPassword` with the inserted password, and Copy in the popup's own menu stores exactly one with the copied password. Chosen in the popup's own menu: a password is generated on open (`GeneratePasswordWithoutBackup`) and Copy is the only action. **Not covered:** the keyboard command; a click that wakes a suspended background (that is where "nothing happens" came from: the woken background is not connected and its toolbar action is disabled, so `openPopup()` was rejected; Chromium's service worker cannot be restarted reliably from Puppeteer, so this was checked by hand in Firefox 160 with `extensions.background.idle.timeout` forced low); Firefox in general. |
| `tests/floatingPopup.e2e.test.ts` | The floating popup (an extension window of type "popup" showing the popup page). In a sign-in window opened with `window.open(..., 'popup,...')` (no toolbar): a click on the field's Kee icon opens it without `chrome.action.openPopup` or a notification, `chrome.windows.create` gets a size and a left/top next to the click, the matched entries are listed, choosing the second one fills the sign-in window and the popup closes, and the context menu still shows that page's entries (the popup is not the foreground tab). It closes with its target tab. The password generator from the context menu opens it and Insert fills the clicked field. In a normal window it opens only with `alwaysOpenFloatingPopup` (set through the settings page and restored), and otherwise `openPopup` is still used. **Not covered:** closing on focus moving to another window and refocusing the target (a headless browser has no window manager; the logic is in the unit tests), and where the window manager really places the window. |
| `tests/contextMenu.e2e.test.ts` | The right-click menu's matched entries, read from the `chrome.contextMenus.create`/`removeAll` calls that `menuHooks.ts` records. They appear after a page loads with no other trigger (ids `matchedLogin-<frame>-<index>`, then the separator, detect-forms and generate-password), leave when the tab navigates to a page with no matches, and choosing the second one fills its credentials. A form in an iframe carries the iframe's frame id and is filled by a click that reports the top frame. A sign-in popup window's matches are listed and filled. |
| `tests/passkeys.e2e.test.ts` | Passkeys (PASSKEYS_PLAN 16.3, WP7). Scenario 1: a passkey is created on the localhost test site (`e2e/mock/passkeySite.ts`), which checks the attestation object, the COSE key and `getPublicKey()` itself. The passkey is stored in the mock vault, popup search finds it with the Passkey chip, and a sign-in with it verifies in the page. The first request carries the exact `clientDataJson`. Scenario 2: Cancel rejects the page with `NotAllowedError` and stores nothing. WP7 mutation checks: a reply corrupted by the mock (`rpIdHash`, UV flag, AAGUID on create; `rpIdHash`, UV flag, malformed DER or a flipped byte of `credentialPublicKey` on get) is refused, the consent window shows its error, and the page gets `NotAllowedError` with no credential. Option B: the mock returns `credentialPublicKey` (the COSE key of the stored key) with every assertion, and the extension verifies the signature with it, so a bit flipped inside a well-formed signature is refused as well. The consent window is driven through its target with real mouse events, and the approve button waits out the 750 ms arming (`e2e/harness/passkeyDriver.ts`). |
| `tests/passkeysFlow.e2e.test.ts` | Passkeys, 16.3 scenarios 3 to 8 and 10 to 10a. Scenario 3: "Use browser or another device" falls through to the browser's own create, with the RP ID and user the page asked for on the virtual authenticator. Scenario 4: each fall-through case (the feature missing, no matching passkey on get, `-7` not offered, `attestation: "direct"`, cross-platform, conditional mediation, `userVerification: "required"` on get and create, an RP ID that is not a suffix of the origin) gives the same outcome, authenticator count and passkey RPCs as the same call with the setting off, and no dialog. Scenario 5: a same-origin and a cross-origin iframe use the browser's functions with no dialog (the cross-origin one may only get). Scenario 6: an excluded credential shows "already exists", and OK rejects `InvalidStateError`. Scenario 7 is `it.skip`: adding a passkey to an existing login is deferred to a later release (see "Passkeys, not covered in the suite" below). Scenario 8: a server error after approval (`session.mock.passkeys.failNext`) shows the error state; "Try the browser instead" falls through, and "Close" rejects. Scenario 10: the worker is stopped (`ServiceWorker.stopAllWorkers`) while the dialog is open (the page gets `NotAllowedError`, the stored record has only the minimal keys, and the window closes when the worker stops), and before the dialog during a slow lookup (the call falls through). Scenario 10a: the window's close button rejects `NotAllowedError`, and a tab that navigates away closes the window. |
| `tests/passkeysAttacks.e2e.test.ts` | Passkeys, 16.3 scenario 9 (9(e) was removed by plan C7). (a) a page script posts a forged handshake, forged begin and decision messages and a forged approval: no second window and no server call beyond the real lookup. (b) a Proxy challenge and a fake ArrayBuffer are refused by the browser with no dialog; a getter whose value changes between reads gives Kee one snapshot, and the server only receives the first value. (c) an iframe and `window.open` of the consent page open nothing (any target left behind has no consent UI), and the real request still works. (d) with a consent window open, a get in another tab falls through to the browser's authenticator. (f) ten creates at once: one dialog, nine `NotAllowedError`, then the per-tab limit sends the next valid call to the browser. (g) a click inside the 750 ms arming window does not approve. (h) `FindPasskeys` held for 3 s: the call falls through, no dialog appears, and no assertion is requested. (i) no open database: the call falls through after `FindPasskeys` returns nothing, with no other passkey RPC. |
| `tests/passkeysStale.e2e.test.ts` | Passkeys, 16.3 scenario 11. The extension is reloaded (`chrome.runtime.reload`) with a page that has the wrapper open. The wrapper stays on the page, and the page's next call falls through to the browser (within 2 s; the bridge's ping gives up after 150 ms). Its own browser, because it reloads the extension. |
| `tests/passkeysLocale.e2e.test.ts` | Passkeys, 16.3 scenario 12: the consent window in German. `it.fails` (TODO): the `de` locale has no `passkey_*` strings yet (they are added through Transifex, and CLAUDE.md forbids editing other locales by hand), so the dialog falls back to English. Change it to a plain test once the German strings are synced. |

`it.fails` tests are the product risks that the suite can see but the product does not yet handle.
Each has a `TODO` in its name and a comment. Such a test passes while the risk is present and must
be changed to `it` once the product is fixed. Right now there are two in `writeV2`, both about updates that reset
a stored icon (DTOV2_REMAINING_WORK.md section 1.3, MergeEntries copies the source icon): one for an
entry whose icon could not be resolved, and one for a resolved icon when the page has no favicon.
The test site suite (`testsite.e2e.test.ts`) has one more: a change form not recorded as a password change. 
The test names say what each one checks.

## Architecture

```
e2e/
  mock/
    keeVaultMock.ts  mock Kee Vault: HTTPS page at app-dev.kee.pm:8087, JSON-RPC handler, call log
    vaultModel.ts    the vault model (stored fields) and the v1 and v2 wire builders
    writeRules.ts    what the server accepts, refuses and stores on AddEntry/UpdateEntry/AddLogin/UpdateLogin
    fixtures.ts      default vaults used by the scenarios
    loginSite.ts     HTTPS login site at login.example.com:8444 (plain forms, no scripts)
    passkeyModel.ts  the passkey methods of the mock server (PasskeyRpc.cs rules, switches, corruption)
    passkeySite.ts  localhost test site that calls navigator.credentials and verifies the results in the page
    tls.ts           throwaway self-signed certificate, generated at run time
  harness/
    globalSetup.ts   checks the browser and build, stages the extension, writes the certificate
    chrome.ts        browser discovery, build check, staging copy
    session.ts       E2ESession: launches the browser, owns the servers, reads the popup state
    popupDriver.ts   drives the popup by visible text (buttons, list items, fields, cards)
    saveFlow.ts      submits a login form, then saves or updates from the popup
    passkeyDriver.ts drives the passkey consent window (approve, cancel, arming) and runs site calls as a user gesture
    waitFor.ts       polling helpers (waitFor, quietWindow)
    paths.ts         repository paths and the staging directory
  tests/*.e2e.test.ts
  harness/testSite.ts  starts testsite/server.mjs on a free port for testsite.e2e.test.ts
vitest.e2e.config.ts  (repository root)
```

**Mock Kee Vault.** The vault page (`https://app-dev.kee.pm:8087/`) has
`<div id="keeVaultMagic_existsHere">`. When the extension's content script injects
`lib/linkContentScriptToKeeVaultWebsite.js`, the page answers `KeeAddonEnabled` by sending
`{features}` through `window.messageToKeeAddon`. It then relays every JSON-RPC request the
extension sends to `POST /rpc` on the Node process, and returns the answer with
`messageToKeeAddon({message})`. It pings every 5 seconds. A relayed call that fails is reported as a relay error, which fails the test, unless the page is being left: a reload aborts any fetch in flight, so the page ignores failures after `openVaultPage` sets `window.__keeMockLeaving` or after `pagehide`. Server-initiated requests (such as
`KPRPCListener`) come down an SSE stream, `GET /events`. The page holds no protocol logic. Everything
is in `keeVaultMock.ts`.

**Browser.** `puppeteer-core` (pinned to 25.16.0) starts Chromium in pipe mode with
`enableExtensions`, and installs the staged copy with `browser.installExtension`. Chromium runs with
`--host-resolver-rules` so that the two hosts resolve to `127.0.0.1`, and with
`--ignore-certificate-errors` for the throwaway certificate.

**Error capture.** Every page, worker and service worker is attached through the DevTools protocol.
`Runtime.exceptionThrown` events (uncaught exceptions) fail the test. `console.error` output is
recorded and shown only when a test fails.

**Reading state.** The popup is opened as an extension page. Its Pinia store is read from
`#main`'s `__vue_app__`, which is the same state the background keeps in sync.

## Mock protocol

The mock implements what `src/background/EventSession.ts`, `kprpcClient.ts` and `jsonrpcClient.ts`
send and expect. These are the assumptions:

- **Handshake:** the features are the only setup input. Event sessions have no SRP and no setup
  message. The required features are copied from `FeatureFlags.requiredEventSession` (`required` without `KPRPC_FEATURE_DTO_V2_R2`, so Kee Vault 1 / DTO v1 servers still connect).
- **Shapes (v1):** `GetAllDatabases` returns `{ dbs, config }` (config is `null`). `FindLogins`,
  `AddLogin` and `UpdateLogin` return `EntryDto` (legacy `formFieldList`, `uRLs`, `hTTPRealm`).
  `formFieldList` uses the legacy display names "KeePass username"/"KeePass password".
- **Shapes (v2):** `AllDatabasesAndIcons` returns `[{ database, icons }]`. `AllDatabases` returns
  `DatabaseDto2[]`. `FindEntries`, `AddEntry` and `UpdateEntry` return `EntryDto2` (`fields`,
  `behaviour`, `icon` as `{refId|base64|index}`, `expiryTime` when set). `AllIcons` returns the
  collection, or `null` for a database that is not open.
- **Stored state:** the mock keeps what a server keeps (`MockField` in `vaultModel.ts`): a stored
  value (a `{REF:...}` placeholder for KeePass's own UserName and Password), the resolved value, the
  page, the placeholder handling and the matcher configs. The reads follow DTOV2_REMAINING_WORK.md
  section 1.4: KeePass-property fields have `resolvedValue` and no `value`, "." fields have both,
  empty fields are left out, null members are omitted, enums are names, and a field stored without a
  UUID gets a new one on every read.
- **Write rules (v2):** `writeRules.ts` applies section 1.3 to AddEntry, UpdateEntry, AddLogin and
  UpdateLogin. The mock refuses (JSON-RPC error, recorded as unexpected, so the test fails) what the
  server would refuse: an enum that is not a name string (a number, or an unknown name), a
  UserName/Password value that is not a string, an UpdateEntry whose `oldLoginUUID` is not in that
  database ("could not be resolved"), an unknown icon refId, and a page or field UUID of the wrong
  type. It accepts what the server accepts and stores it as the server does: `uniqueID` ignored
  (a new UUID is made on AddEntry); behaviour and authentication methods applied on AddEntry only;
  fields replaced on update, with a stored placeholder kept when the incoming text is its resolved
  text; `page` stored as `max(page, 1)`; `placeholderHandling` "Default" stored as null; null
  matcher configs stored as an empty list, with null elements removed; the "." value stored raw;
  `expiryTime` applied when the server advertises `KPRPC_FEATURE_ENTRY_EXPIRY_WRITE` (absent or null leaves it, `""` clears it, an ISO UTC string sets it, and any other value is refused; a member sent without the flag is refused too); the icon replaced on update, even when none is sent (MergeEntries); URLs
  merged, or replaced for `urlMergeMode` 5. A matcher without a `matcherType` is Custom, as on the
  server (`FieldMatcherType` is nullable).
- **Write rules (v1):** the username and password are chosen by type (`FFTusername`,
  `FFTpassword`), as in `KeePassRPCService.DTOV1.cs`, not by display name. Other fields become "."
  fields named by `displayName`. Page -1 is stored as 1. The four flags map to one behaviour, and
  the entry gets it on both add and update. What the legacy server does with an omitted icon on
  update is not verified; the mock keeps the stored icon in that case.
- **Gating:** the six v2 methods are answered with a JSON-RPC error (`-32601`) unless
  `KPRPC_FEATURE_DTO_V2_R2` is advertised. The same error is recorded as an unexpected call, so
  a test fails whenever the extension makes a call a real server would reject. Unknown methods are
  handled the same way.
- **Passkeys (`passkeyModel.ts`):** the three passkey methods are answered only when a test advertises `KPRPC_FEATURE_PASSKEYS` (`FEATURE_PASSKEYS`). Without it they are recorded as unexpected, like the v2 methods. The model follows `PasskeyRpc.cs`: the same check order, the error code at the start of the message, strict base64url, the replay cache, the canonical `clientDataJson`, and the same stored fields (`StoredPasskey` on the entry, never in a DTO). Switches on `session.mock.passkeys`: `databasesOpen` (false: nothing is found, and create and get give `PASSKEY_NOT_FOUND`), `canCreate` (false: the databases report `canCreate: false`, and create gives `PASSKEY_DB_NOT_WRITABLE`), `findDelayMs` (holds each `FindPasskeys` reply), and `corruptNext` (alters the next reply of a kind it fits: `rpIdHash`, `uv` or `aaguid` on create; `rpIdHash`, `uv`, `signature` (a bit flipped in `r`) or `signatureShape` (a truncated DER) on get), and `failNext` (the next create or get fails with `PASSKEY_STORAGE_FAILED` or `PASSKEY_INTERNAL` after the user approved, nothing stored). `reset()` restores all of them. Not modelled: the recycle bin, entries hidden from Kee, parent groups, and client feature checks.
- **Matching:** `FindLogins`/`FindEntries` match by host name when no uuid is given, and by uuid
  when one is (as KeePassRPC does). Entries from the database named in `dbFileName` only.
- **Signals:** `KPRPCListener` with params `[code]`. Code 4 causes a refresh.

Values are invented. Icons are placeholder strings, not images. Field identities come from the
legacy `FFTusername`/`FFTpassword` types (v1) and from `valuePath` `UserName`/`Password` (v2).

## Adding a scenario

1. Put the data in `e2e/mock/fixtures.ts` (a new vault function), or build it inline. The model is
   `MockDatabase` / `MockEntry` in `vaultModel.ts`, and it produces both wire shapes.
2. In a test file under `e2e/tests/`, use one `E2ESession` per file:

   ```ts
   describe.skipIf(!browserAvailable())("my area", () => {
       let session: E2ESession;
       beforeAll(async () => { session = await E2ESession.start(); }, 120000);
       afterAll(async () => { await session?.close(); });
       afterEach(async () => { await session.endTest(); });

       it("does the thing", async () => {
           await session.connectVault({ features: [...BASE_FEATURES, FEATURE_DTO_V2, FEATURE_DTO_V2_R2] });
           const login = await session.openLoginPage("/login");
           await waitFor(() => session.mock.callsTo("FindEntries").length > 0, { description: "..." });
           // assert on session.mock.calls, session.mock.databases, the page, or session.popupState(popup)
       });
   });
   ```

3. Wait with `waitFor` (it polls and fails with a description). Do not add fixed sleeps. Use
   `quietWindow(ms)` only to assert that something did *not* happen, and keep it short.
4. `connectVault` resets the mock, reloads the vault page, and waits until the popup sees the
   databases. The features are read by the vault page when it loads, so a new feature list needs
   another `connectVault`.
5. Write requests are recorded in `session.mock.calls` with their full `params`. Use
   `session.mock.callsTo("AddEntry")[0].params` for write-path checks, and `session.mock.databases`
   for the stored state after a write.

Fixtures use `defaultLoginFields(username, password, matchers?)` for the default UserName and Password
fields. A stored placeholder or a "." field is built by hand (see `richPersonalEntry` in
`fixtures.ts`).

**Driving the popup.** `e2e/harness/popupDriver.ts` clicks and types by visible text (`clickButton`,
`clickListItem`, `setFieldText`, `hoverValueTooltip`), and selects an entry card by its title
(`expandEntry`, `openEntryEditor`). `e2e/harness/saveFlow.ts` submits a login form and saves or updates
from the popup (`submitAndSaveNew`, `submitAndOpenPopup`).

- The popup takes the submitted data from the foreground tab when it connects. So submit the form
  first, then open the popup. `session.openPopupWithSubmittedData()` opens it in a background tab
  (so the login tab stays the foreground tab) and retries until the data is there.
- Opening the editor (`openEntryEditor`) leaves the save state in the background, and the popup then
  offers to continue saving instead of showing search. A test that only reads an entry uses
  `expandEntry`. The background is shared by the tests of one file, so an editor-opening test can
  change how a later test's popup looks.
- The popup saves straight to the remembered group after one save, so the "Next" step is skipped.
  `submitAndSaveNew` handles both cases, and the test asserts the database that was written.
- `E2ESession.start({ lang: "de" })` starts the browser in another UI language.

`session.endTest()` (in `afterEach`) fails the test on any uncaught exception, any unexpected
JSON-RPC call, or any protocol error the page reports.

## Debugging

- Run one file: `npx vitest run -c vitest.e2e.config.ts e2e/tests/gating.e2e.test.ts`.
- Watch the browser: `E2E_HEADED=1`.
- See the browser's stderr: `E2E_DEBUG_BROWSER=1`.
- Failure messages include recent `console.error` output from the extension and the pages.
- Inspect what the extension asked for: `session.mock.calls`, `session.mock.unexpected`.
- The staged extension and profiles are in `.testing-web-ext-e2e/`. Profiles are removed after
  each file. Run `rm -rf .testing-web-ext-e2e` to clean up.

## Not covered

- **Real KeePassRPC.** The WebSocket transport, SRP, AES encryption and the real C# server
  behaviour are not tested. The mock models only the event session, which is the Kee Vault path.
  The v2 scenarios run over the event session because the mock is the only server here. They
  check the extension's use of the DTOs, not the R2 server.
- **Firefox.** The suite covers only the Chrome build.
- **Insert into a field.** The success path of the generator's Insert (see `insertTarget`): the context menu and the keyboard command cannot be triggered from a test.
- **Favicons.** The popup's favicon fetch is not exercised: headless tabs have no favicon, so a save
  sends no icon. The icon-on-save path has no test.
- **Translations.** Only German is checked, and only the default field names in the popup's tooltip.
  The other locales and the save screens are not checked.
- **Background-page internals.** Only the observable state is read (the popup store and the calls).
  The content script's store is not read directly.
- **Passkeys, not covered in the suite:** adding a passkey to an existing login entry (16.3 scenario 7 is `it.skip`: deferred to a later release by owner decision R6); German wording of the consent window (scenario 12 is `it.fails` until the German strings are synced); the real KeePassRPC passkey methods (the mock models them); Firefox.
- **Timing of negative assertions.** "Nothing was filled" is asserted with a short window after the
  mock answered. A very slow fill would not be caught.

## Known limitations

- The vault and login sites use fixed ports (8087 and 8444). Test files therefore run one at a
  time (`fileParallelism: false`).
- A popup-driven test can be slowed by an animation or a late reply, so the helpers wait and retry
  (`clickButton`, `expandEntry`, the search box). A wait that never ends fails with the description of
  what it waited for.
- **A lost reply in the popup (open question).** Once in a while, the details of an expanded entry
  (the `findMatches` reply) never reached the popup: `FindEntries` was called, and no error was logged.
  Asking again fixes it, and `expandEntry` does so after 2 seconds. The cause is not known. Dead
  popup ports were checked and are not the explanation on their own. The product's reply path is the
  place to look if this shows up outside the tests.
- Each file starts a new browser (a few seconds each). The suite is about 20 seconds in total.
- **Passkey tests and the authenticator.** The browser's own virtual authenticator stops answering when another DevTools session of the same page is detached (`WebAuthn.getCredentials` then fails with "not been enabled for this session"). The passkey helpers therefore use one session per page (`pageSession` in `passkeyDriver.ts`) and never detach it.
- **Worker stop and the Kee Vault page.** After `ServiceWorker.stopAllWorkers`, reloading the Kee Vault page did not bring the extension's database refresh back in the tests until the toolbar popup was opened. The passkey stop tests wake the worker that way (`wakeWorker`). Not investigated further.
