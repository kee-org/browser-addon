// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_NAME_WORDS, LoginControl, findUsernameIndex, normaliseLabelText } from "../page/loginFields";
import { FormUtils } from "../page/formsUtils";

// Form controls built from HTML. Text controls are usable unless marked data-hidden (the pure rule
// does not look at styles; the visibility test below uses real hidden elements).
const NON_TEXT = ["hidden", "checkbox", "radio", "submit", "button", "file", "image", "reset"];

function controlsIn(html: string): LoginControl[] {
    const form = document.createElement("form");
    form.innerHTML = html;
    document.body.appendChild(form);
    return Array.from(form.querySelectorAll("input")).map(element => {
        const type = element.type.toLowerCase();
        const kind = type === "password" ? "password" : NON_TEXT.includes(type) ? "other" : "text";
        return { element, kind, usable: !element.hasAttribute("data-hidden") };
    });
}

// The name of the chosen username field, or null.
function usernameOf(html: string): string | null {
    const controls = controlsIn(html);
    const index = findUsernameIndex(controls);
    return index < 0 ? null : controls[index].element.getAttribute("name");
}

beforeAll(() => {
    // jsdom has no innerText, which the label collection reads. textContent is close enough here.
    Object.defineProperty(HTMLElement.prototype, "innerText", {
        configurable: true,
        get() {
            return this.textContent;
        }
    });
});

afterEach(() => {
    document.body.innerHTML = "";
});

const PW = "<input type=\"password\" name=\"pw\">";

describe("findUsernameIndex, rule 1: autocomplete tokens", () => {
    it.each<[string, string, string | null]>([
        [
            "autocomplete=username beats an earlier text field",
            `<input name="first"><input name="acct" autocomplete="username">${PW}`,
            "acct"
        ],
        [
            "autocomplete=username beats a text field that is nearer the password",
            `<input name="acct" autocomplete="username"><input name="nearer">${PW}`,
            "acct"
        ],
        [
            "username is a whole token, so nousername and username-hint do not count",
            `<input name="a" autocomplete="nousername"><input name="b" autocomplete="username-hint">${PW}`,
            "b"
        ],
        [
            "username among other tokens counts",
            `<input name="a"><input name="b" autocomplete="webauthn username">${PW}`,
            "b"
        ],
        [
            "email token wins over position when there is no username token",
            `<input name="mail" autocomplete="email"><input name="other">${PW}`,
            "mail"
        ],
        [
            "webauthn token wins over position too",
            `<input name="a" autocomplete="webauthn"><input name="other">${PW}`,
            "a"
        ],
        [
            "email token loses to a username token, wherever it is",
            `<input name="mail" type="email" autocomplete="email"><input name="u" autocomplete="username">${PW}`,
            "u"
        ],
        [
            "a hidden field with the username token is not chosen",
            `<input name="u" autocomplete="username" data-hidden><input name="real">${PW}`,
            "real"
        ]
    ])("%s", (_name, html, expected) => {
        expect(usernameOf(html)).toBe(expected);
    });
});

describe("findUsernameIndex, rule 2: the last identifier field before the password", () => {
    it.each<[string, string, string | null]>([
        ["takes the last text field before the password", `<input name="a"><input name="b">${PW}`, "b"],
        ["never takes a field after the password", `<input name="a">${PW}<input name="after">`, "a"],
        [
            "skips a hidden field (a honeypot) that sits before the password",
            `<input name="a"><input name="honeypot" data-hidden>${PW}`,
            "a"
        ],
        ["no username when only a hidden field precedes the password", `<input name="h" data-hidden>${PW}`, null],
        ["no username when the password is the first field", `${PW}<input name="after">`, null],
        [
            "a full-name field is excluded, so the e-mail before the password wins",
            "<input name=\"x\" placeholder=\"Full name\"><input name=\"mail\"><input type=\"password\" name=\"p\">",
            "mail"
        ],
        [
            "a full-name field alone is not a username",
            `<label>Full name <input name="f"></label>${PW}`,
            null
        ],
        ["a first name field is excluded", `<input name="a" aria-label="First name">${PW}`, null],
        ["a last-name field is excluded", `<input name="a" placeholder="Last name">${PW}`, null],
        ["an autocomplete=name field is excluded", `<input name="a" autocomplete="name">${PW}`, null],
        ["a search box is excluded", `<input name="q" type="search">${PW}`, null],
        ["a search box is excluded by its autocomplete=search too", `<input name="q" autocomplete="search">${PW}`, null],
        ["an OTP code field is excluded", `<input name="a" placeholder="Verification code">${PW}`, null],
        ["a telephone field is excluded", `<input name="tel1" type="tel">${PW}`, null],
        [
            "a field that is excluded falls back to an earlier identifier",
            `<input name="user"><input name="q" type="search">${PW}`,
            "user"
        ],
        [
            "email or phone is a login field, not a phone field",
            `<input name="x" placeholder="Email or phone">${PW}`,
            "x"
        ],
        ["an opaque name with no hint is taken by position", `<input name="f_x9">${PW}`, "f_x9"],
        [
            "a German label before the password is taken by position too",
            `<label for="k1">Kennung</label><input id="k1" name="f_k1">${PW}`,
            "f_k1"
        ]
    ])("%s", (_name, html, expected) => {
        expect(usernameOf(html)).toBe(expected);
    });
});

describe("findUsernameIndex, rule 2: a single login-word field, wherever it is", () => {
    it("takes a login-named field even when another text field sits between it and the password", () => {
        expect(usernameOf(`<input name="login"><input name="rememberme" type="text">${PW}`)).toBe("login");
    });

    it("takes a login-labelled field with an opaque name over an earlier text field", () => {
        expect(usernameOf(`<input name="f_a"><label for="z">Benutzername</label><input id="z" name="f_z"><input name="f_b">${PW}`)).toBe("f_z");
    });

    it("falls through to the position rule when two fields read as login names", () => {
        expect(usernameOf(`<input name="login"><input name="username"><input name="other">${PW}`)).toBe("other");
    });

    it("ignores a login-word field that is a non-identifier (a login word inside a search box)", () => {
        expect(usernameOf(`<input name="login_search" type="search"><input name="real">${PW}`)).toBe("real");
    });

    it("ignores a hidden login-word field", () => {
        expect(usernameOf(`<input name="login" data-hidden><input name="real">${PW}`)).toBe("real");
    });

    it("an autocomplete=username field still beats a login-word field", () => {
        expect(usernameOf(`<input name="login"><input name="acct" autocomplete="username">${PW}`)).toBe("acct");
    });
});

describe("findUsernameIndex, rule 4: a form without a password field", () => {
    it("takes a single type=email field", () => {
        expect(usernameOf("<input type=\"email\" name=\"x\">")).toBe("x");
    });

    it("takes a single field whose name reads as a login name", () => {
        expect(usernameOf("<input name=\"login_name\">")).toBe("login_name");
    });

    it("takes a single field whose label reads as a login name, with an opaque name", () => {
        expect(usernameOf("<label for=\"z\">Benutzername</label><input id=\"z\" name=\"f_z\">")).toBe("f_z");
    });

    it("has no username when there are two candidates", () => {
        expect(usernameOf("<input type=\"email\" name=\"a\"><input name=\"user\">")).toBeNull();
    });

    it("has no username when no field looks like one", () => {
        expect(usernameOf("<input name=\"q\">")).toBeNull();
    });

    it("ignores a hidden candidate when it counts the candidates", () => {
        expect(usernameOf("<input type=\"email\" name=\"a\" data-hidden><input name=\"user\">")).toBe("user");
    });

    it("does not treat a search box as a login name", () => {
        expect(usernameOf("<input type=\"search\" name=\"user\">")).toBeNull();
    });
});

describe("findUsernameIndex, identifier spelling", () => {
    it.each([
        ["camelCase", "userName"],
        ["snake_case", "user_name"],
        ["kebab-case", "user-name"],
        ["upper case", "USER_NAME"]
    ])("reads %s names as words (%s)", (_style, name) => {
        expect(usernameOf(`<input name="${name}">`)).toBe(name);
    });

    it("does not match a word inside a longer Latin word", () => {
        expect(usernameOf("<input name=\"superuser\">")).toBeNull();
    });

    it("matches a Japanese login word inside a run of kana", () => {
        expect(usernameOf("<input name=\"a\" placeholder=\"ログインしてください\">")).toBe("a");
    });
});

describe("LOGIN_NAME_WORDS, one or more words per language", () => {
    // Each example is a label or placeholder in that language, with an opaque name. Each one must be
    // recognised as a login name on its own, in a form without a password field.
    it.each<[string, string]>([
        ["en", "User name"],
        ["en", "Login"],
        ["de", "Benutzername"],
        ["de", "Anmeldename"],
        ["fr", "Identifiant"],
        ["fr", "Nom d'utilisateur"],
        ["es", "Nombre de usuario"],
        ["it", "Nome utente"],
        ["pt", "Nome de usuário"],
        ["nl", "Gebruikersnaam"],
        ["pl", "Nazwa użytkownika"],
        ["sv", "Användarnamn"],
        ["da", "Brugernavn"],
        ["no", "Brukernavn"],
        ["tr", "Kullanıcı Adı"],
        ["ru", "Имя пользователя"],
        ["ru", "Логин"],
        ["ja", "ユーザー名"],
        ["ja", "ユーザーID"],
        ["zh", "用户名"],
        ["zh", "账号"],
        ["ko", "아이디"]
    ])("%s: %s", (lang, label) => {
        expect(LOGIN_NAME_WORDS[lang]).toBeDefined();
        expect(usernameOf(`<input name="f_1" placeholder="${label}">`)).toBe("f_1");
        expect(usernameOf(`<input name="f_1" aria-label="${label}">`)).toBe("f_1");
    });

    it("has a word list for every language the spec names", () => {
        expect(Object.keys(LOGIN_NAME_WORDS).sort()).toEqual(
            ["da", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "no", "pl", "pt", "ru", "sv", "tr", "zh"].sort()
        );
    });

    it("normalises camelCase, separators and case the same way for text and word lists", () => {
        expect(normaliseLabelText("userName")).toBe("user name");
        expect(normaliseLabelText("user_name")).toBe("user name");
        expect(normaliseLabelText("E-Mail")).toBe("e mail");
        expect(normaliseLabelText("ユーザーID")).toBe("ユーザーid");
    });
});

describe("findUsernameIndex, the rule set end to end on realistic forms", () => {
    it("registration with an empty autocomplete=username field: that field is the filling target", () => {
        // Filling is about to type into the empty username field, so it is the username. A submission
        // skips empty fields (see the getFormFields tests below), which gives the e-mail.
        expect(
            usernameOf(
                `<input name="fullName" autocomplete="name">
                 <input name="email" type="email" autocomplete="email">
                 <input name="newUsername" autocomplete="username">
                 <input type="password" name="password">
                 <input type="password" name="confirm">`
            )
        ).toBe("newUsername");
    });

    it("registration without an autocomplete username: the e-mail is still the username", () => {
        expect(
            usernameOf(
                `<label>Full name <input name="name"></label>
                 <label>E-mail <input name="f_m1"></label>
                 ${PW}
                 <input type="password" name="confirm">`
            )
        ).toBe("f_m1");
    });

    it("registration with a Full name and passwords only: no username", () => {
        expect(
            usernameOf(
                `<label>Full name <input name="name"></label>
                 ${PW}
                 <input type="password" name="confirm">`
            )
        ).toBeNull();
    });

    it("two-step first page with a single autocomplete=username field: that field", () => {
        expect(usernameOf("<input name=\"q1\" autocomplete=\"username\">")).toBe("q1");
    });
});

describe("FormUtils.getFormFields uses the rules with real visibility and submission state", () => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as any;

    // jsdom has no layout, so every element has a zero-size box and isVisible would call it hidden.
    // Give each element a visible box (display:none still hides it through its computed style).
    beforeEach(() => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
            () => ({ left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }) as DOMRect
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function formWith(html: string): HTMLFormElement {
        const form = document.createElement("form");
        form.innerHTML = html;
        document.body.appendChild(form);
        return form;
    }

    it("does not choose a field hidden with display:none (a honeypot before the password)", () => {
        // The honeypot is the nearest field to the password, so only its visibility keeps it out.
        const form = formWith(`<input name="real"><input name="honeypot" style="display:none">${PW}`);
        const result = new FormUtils(logger).getFormFields(form, false, 50);
        const username = result.otherFields[result.actualUsernameIndex];
        expect(username.DOMelement.getAttribute("name")).toBe("real");
    });

    it("reports -1 when the form has no username, so no field is treated as one", () => {
        const form = formWith(`<label>Full name <input name="name"></label>${PW}`);
        const result = new FormUtils(logger).getFormFields(form, true, 50);
        expect(result.actualUsernameIndex).toBe(-1);
    });

    it("on a submission, an empty field before the e-mail is not the username", () => {
        const form = formWith(
            `<input name="newUsername" autocomplete="username" value="">
             <input name="f_m1" value="erin@example.test">
             <input type="password" name="p" value="secret">`
        );
        const result = new FormUtils(logger).getFormFields(form, true, 50);
        expect(result.actualUsernameIndex).toBe(1);
        expect(result.otherFields[result.actualUsernameIndex].DOMelement.getAttribute("name")).toBe("f_m1");
    });

    it("when filling, the same empty field is the username (it is about to be filled)", () => {
        const form = formWith(
            `<input name="newUsername" autocomplete="username" value="">
             <input name="f_m1">
             <input type="password" name="p">`
        );
        const result = new FormUtils(logger).getFormFields(form, false, 50);
        expect(result.actualUsernameIndex).toBe(0);
    });
});
