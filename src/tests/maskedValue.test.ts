import { describe, expect, it } from "vitest";
import { isMaskedValue } from "../common/maskedValue";

describe("isMaskedValue", () => {
    it.each([
        ["asterisks", "********", true],
        ["bullets", "••••••••", true],
        ["black circles", "●●●●", true],
        ["bullet operators", "∙∙∙∙∙∙∙∙", true],
        ["middle dots", "········", true],
        ["mixed mask characters", "*•*•", true],
        ["single asterisk", "*", true],
        ["single bullet", "•", true]
    ])("treats %s as masked", (_name, value, expected) => {
        expect(isMaskedValue(value)).toBe(expected);
    });

    it.each([
        ["empty string", ""],
        ["undefined", undefined],
        ["null", null],
        ["whitespace only", "   "],
        ["mask characters with a space", "** **"],
        ["normal text", "hunter2"],
        ["mask characters mixed with letters", "pa**word1"],
        ["single asterisk mixed with letters", "pass*word"],
        ["fullwidth asterisk lookalike", "＊＊＊＊"],
        ["fullwidth bullet lookalike", "･･"],
        ["mask characters with trailing newline", "****\n"]
    ])("does not treat %s as masked", (_name, value) => {
        expect(isMaskedValue(value as string)).toBe(false);
    });
});
