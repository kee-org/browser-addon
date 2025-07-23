import { collectLabelTexts } from "../common/model/Field";

/*
  Username field detection for login and registration forms. Pure: the caller (FormUtils.getFormFields)
  lists the form's controls in DOM order and says which of them are usable. Nothing here reads the page
  beyond the attributes and labels of the elements it is given.

  Rules, applied in order. The first rule that finds a field wins. The result is an index into the
  controls list, or -1 when the form has no username.
  1. Autocomplete. A usable text field with the autocomplete token "username" is the username (the
     first one, if there are several). Otherwise a usable text field with the token "email" or
     "webauthn" is. A "username" token therefore always beats an "email" token.
  2. Login words, for a form with a password field. If exactly one usable text field that is not a
     non-identifier has a name, id, label or placeholder that reads as a login name (LOGIN_NAME_WORDS),
     it is the username. Several such fields fall through to rule 3.
  3. Position, for a form with a password field. Walk back from the first password field and take the
     first usable text field that does not look like a non-identifier (NON_IDENTIFIER_WORDS and the
     NON_IDENTIFIER_AUTOCOMPLETE tokens, or type=search/tel). This is Chromium's heuristic. A field
     after the password is never chosen. If every candidate is excluded, there is no username.
  4. No password field (the first step of a two-step login). Exactly one usable text field that is
     type=email, or whose name, id, label or placeholder reads as a login name, is the username.
     Zero or several candidates mean no username.

  "Usable" means the field is visible and, when the form is being submitted, filled in. Hidden fields
  (honeypots, collapsed dropdowns) are never chosen. The first password field is the anchor for rule 2
  whether or not it is visible, so a form that is revealed later still has the same username.

  Text matching. Texts are normalised by splitting camelCase, turning `_ - .` into spaces, lower-casing
  and collapsing spaces, so "userName", "user_name" and "user-name" all read "user name". Word boundaries
  are checked only at word edges that are Latin, Cyrillic, Greek or digits. JavaScript's \b does not
  work for those scripts, and \p{L} would also reject CJK words that run into a kana or particle
  ("ユーザーid", "아이디를"). Word lists are per language. To add a language, add a row.
*/

// The word lists below are written as they read. They are normalised the same way as the texts they
// are matched against, so "E-Mail" in a list matches "e-mail", "E-mail" and "eMail".
export const LOGIN_NAME_WORDS: Record<string, string[]> = {
    en: ["user", "username", "user name", "login", "log in", "account", "e-mail", "email", "identifier", "member"],
    de: ["benutzer", "benutzername", "nutzername", "anmeldename", "kennung", "e-mail"],
    fr: ["identifiant", "utilisateur", "nom d'utilisateur", "courriel", "compte", "connexion"],
    es: ["usuario", "nombre de usuario", "correo", "cuenta", "acceso"],
    it: ["utente", "nome utente", "accesso"],
    pt: ["usuário", "utilizador", "nome de usuário", "conta"],
    nl: ["gebruikersnaam", "gebruiker", "inlognaam"],
    pl: ["użytkownik", "nazwa użytkownika", "login"],
    sv: ["användarnamn"],
    da: ["brugernavn"],
    no: ["brukernavn"],
    tr: ["kullanıcı adı"],
    ru: ["логин", "пользователь", "имя пользователя", "почта"],
    ja: ["ユーザー名", "ログイン", "ユーザーid"],
    zh: ["用户名", "账号", "帐号", "登录"],
    ko: ["아이디", "사용자"]
};

// Words that show a field asks for something other than the account identifier. Matched only when the
// text is not also a login name ("Email or phone" is a login field).
export const NON_IDENTIFIER_WORDS: Record<string, string[]> = {
    en: [
        "search",
        "captcha",
        "otp",
        "code",
        "one time",
        "verification",
        "phone",
        "telephone",
        "mobile",
        "postal",
        "zip",
        "postcode",
        "first name",
        "last name",
        "full name",
        "given name",
        "family name",
        "surname"
    ],
    de: ["suche", "vorname", "nachname", "telefon", "telefonnummer", "postleitzahl", "plz"],
    fr: ["recherche", "prénom", "nom de famille", "téléphone", "code postal"],
    es: ["buscar", "nombre completo", "teléfono", "código postal"],
    ru: ["поиск", "телефон"],
    ja: ["検索", "電話番号", "郵便番号", "認証コード"],
    zh: ["搜索", "验证码", "手机号", "邮编"],
    ko: ["검색", "인증번호"]
};

// Words on a button that submits a login. Unlike the lists above, these are matched as lower-case
// substrings of the button's name, text, value and aria labels, so entries must be lower case and
// should not be short fragments that occur inside unrelated words.
export const SUBMIT_WORDS: Record<string, string[]> = {
    en: ["submit", "login", "enter", "log in", "signin", "sign in", "next", "continue"],
    de: ["anmelden", "einloggen", "weiter", "fortfahren"],
    fr: ["connexion", "se connecter", "suivant", "continuer", "valider"],
    es: ["iniciar sesión", "entrar", "acceder", "siguiente", "continuar"],
    it: ["accedi", "entra", "avanti", "continua"],
    pt: ["entrar", "iniciar sessão", "próximo", "seguinte", "continuar"],
    nl: ["inloggen", "aanmelden", "volgende", "doorgaan"],
    pl: ["zaloguj", "dalej"],
    sv: ["logga in", "nästa", "fortsätt"],
    da: ["log ind", "næste", "fortsæt"],
    no: ["logg inn", "neste", "fortsett"],
    tr: ["giriş", "devam", "ileri"],
    ru: ["войти", "вход", "далее", "продолжить"],
    ja: ["ログイン", "サインイン", "次へ"],
    zh: ["登录", "登入", "下一步", "继续"],
    ko: ["로그인", "다음", "계속"]
};

// Words on a button that does something other than submit the login (cancel, go back, recover the
// password, delete, reveal). Same matching as SUBMIT_WORDS: lower-case substrings of the button text.
export const NOT_SUBMIT_WORDS: Record<string, string[]> = {
    en: [
        "reset",
        "cancel",
        "back",
        "abort",
        "undo",
        "exit",
        "empty",
        "clear",
        "captcha",
        "totp",
        "forgot",
        "dismiss",
        "delete",
        "show",
        "reveal"
    ],
    de: ["abbrechen", "zurück", "vergessen", "löschen", "anzeigen"],
    fr: ["annuler", "retour", "oublié", "effacer", "afficher"],
    es: ["cancelar", "volver", "olvid", "borrar", "mostrar"],
    it: ["annulla", "indietro", "dimenticat", "cancella", "mostra"],
    pt: ["cancelar", "voltar", "esquec", "apagar", "mostrar"],
    nl: ["annuleren", "terug", "vergeten", "wissen", "tonen"],
    pl: ["anuluj", "wstecz", "zapomnia", "usuń", "pokaż"],
    sv: ["avbryt", "tillbaka", "glömt", "radera"],
    da: ["annuller", "tilbage", "glemt", "slet"],
    no: ["avbryt", "tilbake", "glemt", "slett"],
    tr: ["iptal", "unuttum", "göster"],
    ru: ["отмена", "назад", "забыли", "удалить", "показать"],
    ja: ["キャンセル", "戻る", "忘れ", "削除", "表示"],
    zh: ["取消", "返回", "忘记", "删除", "显示", "退出"],
    ko: ["취소", "뒤로", "잊으", "삭제", "표시"]
};

// Autocomplete tokens of fields that hold something other than the account identifier.
const NON_IDENTIFIER_AUTOCOMPLETE = new Set([
    "name",
    "given-name",
    "family-name",
    "additional-name",
    "one-time-code",
    "tel",
    "postal-code",
    "search"
]);

const BOUNDED_CHARS = "\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{N}";
const BOUNDED = new RegExp(`[${BOUNDED_CHARS}]`, "u");

export function normaliseLabelText(text: string): string {
    return text
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
        .replace(/[_.-]+/g, " ")
        .replace(/[’‘]/g, "'")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

function wordPattern(word: string): string {
    const text = normaliseLabelText(word);
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const start = BOUNDED.test(text[0]) ? `(?<![${BOUNDED_CHARS}])` : "";
    const end = BOUNDED.test(text[text.length - 1]) ? `(?![${BOUNDED_CHARS}])` : "";
    return start + escaped + end;
}

function wordsRegExp(table: Record<string, string[]>): RegExp {
    return new RegExp(Object.values(table).flat().map(wordPattern).join("|"), "u");
}

const LOGIN_NAME = wordsRegExp(LOGIN_NAME_WORDS);
const NON_IDENTIFIER = wordsRegExp(NON_IDENTIFIER_WORDS);

export type LoginControlKind = "password" | "text" | "other";

export interface LoginControl {
    element: Element;
    kind: LoginControlKind;
    // Visible and, for a submission, filled in. Only text controls are checked.
    usable: boolean;
}

function autocompleteTokens(element: Element): string[] {
    return (element.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

// The texts that say what a field is: its name, id, placeholder and labels (labels include aria-label).
function identifyingTexts(element: Element): string[] {
    const labels = collectLabelTexts(element as HTMLInputElement).labels ?? [];
    return [element.getAttribute("name"), element.id, element.getAttribute("placeholder"), ...labels]
        .filter((text): text is string => !!text)
        .map(normaliseLabelText);
}

function isNonIdentifier(element: Element): boolean {
    const type = (element as HTMLInputElement).type?.toLowerCase();
    if (type === "search" || type === "tel") return true;
    if (autocompleteTokens(element).some(token => NON_IDENTIFIER_AUTOCOMPLETE.has(token))) return true;
    return identifyingTexts(element).some(text => NON_IDENTIFIER.test(text) && !LOGIN_NAME.test(text));
}

function readsAsLoginName(element: Element): boolean {
    return identifyingTexts(element).some(text => LOGIN_NAME.test(text));
}

function isLoginLike(element: Element): boolean {
    if ((element as HTMLInputElement).type?.toLowerCase() === "email") return true;
    return readsAsLoginName(element);
}

/*
 * The index in `controls` of the username field, or -1 when the form has none. See the header for the
 * rules. `controls` must be in DOM order.
 */
export function findUsernameIndex(controls: LoginControl[]): number {
    const usableText: number[] = [];
    controls.forEach((control, index) => {
        if (control.kind === "text" && control.usable) usableText.push(index);
    });

    // Rule 1: autocomplete tokens. "username" first, then "email" and "webauthn".
    const withToken = (tokens: string[]) =>
        usableText.find(index => autocompleteTokens(controls[index].element).some(t => tokens.includes(t))) ?? -1;
    const byUsernameToken = withToken(["username"]);
    if (byUsernameToken >= 0) return byUsernameToken;
    const byEmailToken = withToken(["email", "webauthn"]);
    if (byEmailToken >= 0) return byEmailToken;

    const passwordIndex = controls.findIndex(control => control.kind === "password");
    if (passwordIndex >= 0) {
        // Rule 2: a single field that reads as a login name, wherever it is in the form.
        const loginWords = usableText.filter(
            index => readsAsLoginName(controls[index].element) && !isNonIdentifier(controls[index].element)
        );
        if (loginWords.length === 1) return loginWords[0];

        // Rule 3: the last usable text field before the first password field that is an identifier.
        for (let index = passwordIndex - 1; index >= 0; index--) {
            const control = controls[index];
            if (control.kind === "text" && control.usable && !isNonIdentifier(control.element)) {
                return index;
            }
        }
        return -1;
    }

    // Rule 4: a form without a password field has a username only when exactly one field looks like one.
    const loginLike = usableText.filter(
        index => isLoginLike(controls[index].element) && !isNonIdentifier(controls[index].element)
    );
    return loginLike.length === 1 ? loginLike[0] : -1;
}
