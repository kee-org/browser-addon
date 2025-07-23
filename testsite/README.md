# Kee test site

A small, dependency-free website for checking Kee by hand and from the end-to-end suite. It has
the login, registration, change-password, two-step, single-page, hidden, masked, shadow-DOM,
non-English and very large pages that Kee has to handle. Pages are plain HTML with a little
vanilla JavaScript. Nothing is fetched from the internet and there is no build step.

## Running it

```bash
node testsite/server.mjs              # http://127.0.0.1:8080/
PORT=9000 node testsite/server.mjs    # another port
```

Node 18 or later is enough (the repository itself needs Node 22.22 or later). Stop it with Ctrl+C.
The index page at `http://127.0.0.1:8080/` lists every scenario.

**Why 127.0.0.1 and not localhost.** Kee works out the registrable domain of a page and matches
entries by it. `localhost` has no registrable domain (it is not under a public suffix), so Kee
treats it differently from a real site, and scenarios would test the wrong behaviour. Always use
`http://127.0.0.1:8080/...` in entries and in the address bar, so that the entry and the page have
the same host.

The site is plain HTTP. It does not serve HTTPS.

## Accounts

The accounts live in this browser's `localStorage` for the origin `http://127.0.0.1:<port>`, so
they survive a page reload but not a new browser profile. Each change (a sign in, a
registration, a password change) is kept there until the browser profile is removed or the
seeded accounts are reset (the button on the index page).

| Account | Password | E-mail | Used by |
|---|---|---|---|
| `alice` | `alice-pass-1` | alice@example.test | login, two-step, hidden login, shadow DOM, labels, big page, masked page |
| `carol` | `carol-old-pass` | carol@example.test | change-password (its password is changed by that page) |
| `dave` | `dave-new-pass` | dave@example.test | change-password `?variant=elsewhere` (the stored password is the new one) |

A registration creates an account. Its e-mail (or the optional username) must not already exist.
The wrong password on any form shows an error and keeps the user on the form.

## Using it with the extension

The extension needs a Kee account to save to and fill from, either KeePass with KeePassRPC or Kee
Vault. Either way, create one entry for the site:

1. Add an entry with the URL `http://127.0.0.1:8080/` (or `.../login.html`) and the username and
   password `alice` / `alice-pass-1`. Its title is free.
2. Build the extension, then start a browser with it loaded:

   ```bash
   npm run build-chrome:beta && npm run start:chrome    # Chromium
   npm run build && npm run start:firefox               # Firefox
   ```

   (`npm run dev` and `npm run dev-chrome` also work; see the main README.)
3. Open the scenario pages and check the "What Kee should do" column in the table below. A page
   is only useful when Kee is connected to the database (the popup shows the entries).

Scenarios that should save something (login, register, change-password, spa-login, masked-password)
offer the save from the Kee popup after the submit. Use an entry that does not match the page
(for example a different URL) if you want to see the save offer without an autofill.

### The "https entry on http page" guard

Kee should not fill an entry whose scheme is https into a page served over http. To exercise it:

1. Create an entry whose URL is `https://127.0.0.1:8080/login.html`, with the `alice` account.
2. Open `http://127.0.0.1:8080/login.html`.
3. Expected: Kee does not fill the form, because the entry's scheme is https and the page's is http.

If the form is filled, report it.

## Using it with the end-to-end suite

`npm run test:e2e:build` (or `npm run test:e2e` after a Chrome build) runs
`e2e/tests/testsite.e2e.test.ts`. The suite starts this server itself on a free port, so you do
not need to run `node testsite/server.mjs` first. It also resets the seeded accounts before each
test. See `e2e/README.md` for the browser requirements and how the suite works.

Tests marked `it.fails` record a known gap. They pass while the gap exists and must be changed to
`it` when the product fixes it (the comment above each test says which one).

## Scenarios

| Page | What it exercises | What Kee should do |
|---|---|---|
| `login.html` | Username and password form, a Sign in button, full navigation to `welcome.html` on success. A wrong password shows an error on the form. | Autofill the saved entry. Offer to save a new login after a successful sign in. |
| `register.html` | Registration: "Full name" first, then e-mail, an optional username, password and confirmation. | Save the e-mail (or username) as the username. The full name must never be the username. |
| `change-password.html` | Signed-in change form (current, new, repeat) for `carol`. | Submit the new password, not the current one. Treat the submit as a password change and offer to update the entry (not yet: see the `it.fails` test). |
| `change-password.html?variant=elsewhere` | Sign-in for `dave`, whose password was changed on another device. The stored (old) password fails and the new one works. | Autofill the old password. After the new password succeeds, offer to update the entry with it. |
| `spa-login.html` | Single-page login with no reload. A wrong password shows an error on the same form. | Offer to save the second, correct attempt, never the first wrong one. Note that Kee ignores a second submit of the same form within one second. |
| `two-step.html` | Step 1 has only an e-mail field (`type=email`, `autocomplete=username`) and a Continue button. Step 2 reveals the password on the same page. | Fill the username on step 1. Fill and save the password on step 2. |
| `two-step.html?variant=navigate` | Step 1 navigates to `two-step-password.html`, a password-only page. | Fill the password on the second page. Offer to save after the sign in. |
| `two-step-password.html?email=alice@example.test` | The second step on its own. | Fill the password from the matching entry. |
| `two-step-text.html` | First page of a two-step login: one plain text field (name `q1`, label "Continue with…") marked only by `autocomplete="username"`. No password field. | Fill the username into the field. Never submit the form automatically, even when auto-submit is on. |
| `search.html` | A plain search box (name `q`, no autocomplete hint). | Not a login form: leave it alone. |
| `hidden-login.html` | The login form is in a "Sign in" dropdown (`hidden`), revealed by a click. | Do not fill it before the click. After the click, fill it. |
| `hidden-login.html?variant=clipped` | The login form is clipped to 1 by 1 pixel and never revealed. | Never fill it. |
| `masked-password.html` | Banking style: after the check the page replaces the password with asterisks and stays on the page. | Never offer to save the asterisks. |
| `password-rules.html` | New password field whose `passwordrules` attribute sets required classes, allowed symbols, a length range and a repeat limit. | The password generator offers a password that follows the attribute (e2e: `e2e/tests/passwordRules.e2e.test.ts`). |
| `shadow-login.html` | The username and password inputs are inside an open shadow root of a custom element. | Detect and fill the form inside the shadow root. |
| `shadow-login.html?variant=nested` | The same form inside a second, nested open shadow root. | Detect and fill the nested form. |
| `shadow-late.html` | A custom element with a login form in its open shadow root is added one second after load. | Detect the form added later (the observer watches open shadow roots) and fill it. |
| `shadow-collapsed.html` | The shadow-root login form sits inside a closed `<details>`. | Do not fill it before the details are opened. Fill it after a click opens them. |
| `labels-de.html` | German labels, names and placeholders (Benutzername, Passwort). No autocomplete or `type=email` hints. | Detect the username from its label and fill it. |
| `labels-fr.html` | French labels and names (Identifiant, Mot de passe). No hints. | Detect the username from its label and fill it. |
| `labels-es.html` | Spanish labels and names (Usuario, Contraseña). No hints. | Detect the username from its label and fill it. |
| `labels-it.html` | Italian label (Nome utente) on a field with an opaque name (`f_i1`). No autocomplete or `type=email` hints. | Detect the username from its label and fill it. |
| `labels-ru.html` | Russian placeholder and aria-label (Логин) on a field with an opaque name (`f_r1`). No hints. | Detect the username from its placeholder and fill it. |
| `labels-ja.html` | Japanese label (ユーザーID) on a field with an opaque name (`f_j1`). No hints. | Detect the username from its label and fill it. |
| `opaque-username.html` | A login form whose username field has an opaque name (`f_x9`) and no label, placeholder or hint, just before the password. | Fill the username by its position before the password. |
| `opaque-between.html` | A login form with a field named `login`, then an extra text field (Your reference), then the password. | Fill the login-named field as the username, not the extra field before the password. |
| `register-fullname.html` | Registration: a Full name field named `name` (a generic name), then an e-mail field with an opaque name (`f_m1`), password and confirmation. | Save the e-mail as the username. The Full name is never the username. |
| `register-nameonly.html` | Registration with only a Full name, a password and its confirmation. | Offer a password-only save (no username). The name is not used as the username. |
| `insert-target.html` | Login-style form (its password field has a passwordrules attribute) with a read-only, a disabled and a number field, and a text field inside an open shadow root. `?controlled=1` makes the note field a controlled input (instance value property, input events counted in the page). | Right-click a field, open the generator from the Kee menu and press Insert. The password goes only into the right-clicked field (e2e: `e2e/tests/insertTarget.e2e.test.ts`). |
| `big-dom.html` | A login form after about 9,000 generated elements and nested open shadow roots. | Fill within a few seconds, and keep the page responsive while scanning. |

The index page at `/` shows the same table with links.

## Known gaps (end-to-end `it.fails` tests)

These behaviours do not work yet when the suite was written. Each one has a test that expects the
desired behaviour and is marked `it.fails`:

- Change password: the form is not recorded as a password change (`isPasswordChangeForm` is
  false, because that detection is not implemented yet).

The suite also checks scenarios that already work: the two-step first step, the three non-English
labels, the reveal of a hidden form before the click, and forms inside open shadow roots (flat,
nested, added later, and inside a closed details).

## Files

- `server.mjs`: the static server (no dependencies). Exports `listen()`, which the e2e suite uses.
- `public/*.html`: the pages.
- `public/assets/site.js`: the account store (`window.TestSite`) that every page uses.
- `public/assets/site.css`: styles, including the clipped variant of the hidden login.
