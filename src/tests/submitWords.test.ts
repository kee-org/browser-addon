// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormUtils } from "../page/formsUtils";
import { LOGIN_NAME_WORDS, NOT_SUBMIT_WORDS, SUBMIT_WORDS } from "../page/loginFields";

function makeFormFilling() {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
    return new FormFilling({} as any, { postMessage: vi.fn() } as any, new FormUtils(logger), {} as any, logger, {} as any, vi.fn());
}

function magicWordScore(texts: string[]): number {
    return (makeFormFilling() as any).scoreAdjustmentForMagicWords(texts, 1, {}, {});
}

describe("submit and non-submit word lists", () => {
    it("have an entry for every language that has a login word list", () => {
        const languages = Object.keys(LOGIN_NAME_WORDS);
        for (const lang of languages) {
            expect(SUBMIT_WORDS[lang], `SUBMIT_WORDS.${lang}`).toBeDefined();
            expect(NOT_SUBMIT_WORDS[lang], `NOT_SUBMIT_WORDS.${lang}`).toBeDefined();
        }
    });

    it("keep the English submit and non-submit words unchanged", () => {
        expect(SUBMIT_WORDS.en).toEqual(["submit", "login", "enter", "log in", "signin", "sign in", "next", "continue"]);
        expect(NOT_SUBMIT_WORDS.en).toEqual([
            "reset", "cancel", "back", "abort", "undo", "exit", "empty", "clear",
            "captcha", "totp", "forgot", "dismiss", "delete", "show", "reveal"
        ]);
    });

    it("contain only lower-case entries", () => {
        for (const list of [SUBMIT_WORDS, NOT_SUBMIT_WORDS]) {
            for (const words of Object.values(list)) {
                for (const w of words) {
                    expect(w).toBe(w.toLowerCase());
                }
            }
        }
    });

    it("have no submit word that contains a non-submit word, or the reverse", () => {
        const submit = Object.values(SUBMIT_WORDS).flat();
        const notSubmit = Object.values(NOT_SUBMIT_WORDS).flat();
        for (const s of submit) {
            for (const n of notSubmit) {
                expect(s.includes(n), `submit "${s}" contains non-submit "${n}"`).toBe(false);
                expect(n.includes(s), `non-submit "${n}" contains submit "${s}"`).toBe(false);
            }
        }
    });
});

describe("submit button words in scoreAdjustmentForMagicWords", () => {
    it("scores a German submit button as a submit", () => {
        expect(magicWordScore(["anmelden"])).toBe(1);
    });

    it("scores a German recovery link as not a submit", () => {
        expect(magicWordScore(["passwort vergessen?"])).toBe(-1);
    });

    it("still scores an English submit button as a submit", () => {
        expect(magicWordScore(["sign in"])).toBe(1);
    });

    it("scores a Japanese cancel button as not a submit", () => {
        expect(magicWordScore(["キャンセル"])).toBe(-1);
    });

    it("scores a button with both kinds of word as neutral", () => {
        expect(magicWordScore(["log in", "cancel"])).toBe(0);
    });
});
