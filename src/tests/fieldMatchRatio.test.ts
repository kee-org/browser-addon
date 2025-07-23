// @vitest-environment jsdom
// Auto-fill field match ratio: fields that are not visible on the page should not be counted
// in its denominator, because an entry can never fill them. Honeypot and tracking inputs are
// the common case. If every countable field looks hidden, all of them are counted again so a
// wrong visibility reading cannot make the ratio worse than before.
import { describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormUtils } from "../page/formsUtils";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";

function makeLogger() {
    return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
}

function matched(type: string, id: string) {
    const el = document.createElement("input");
    el.type = type;
    el.id = id;
    document.body.appendChild(el);
    return {
        field: new Field({ type: type === "password" ? "password" : "text", locators: [new Locator({ id, type })] }),
        DOMelement: el,
        highestScore: null
    } as any;
}

const entry = new Entry({
    uuid: "e1",
    URLs: ["https://example.com/"],
    matchAccuracy: 50,
    fields: [
        new Field({ name: "Username", type: "text", value: "me", locators: [new Locator({ id: "user", type: "text" })] }),
        new Field({ name: "Password", type: "password", value: "pw", locators: [new Locator({ id: "pw", type: "password" })] })
    ]
});

function score(otherIds: string[], visibility: { password: boolean[]; other: boolean[] }) {
    const logger = makeLogger();
    const ff = new FormFilling({} as any, { postMessage: vi.fn() } as any, new FormUtils(logger), {} as any, logger, {} as any, vi.fn());
    const result = (ff as any).calculateRelevanceScore(
        entry,
        [matched("password", "pw")],
        [matched("text", "user"), ...otherIds.map(id => matched("text", id))],
        0,
        true,
        { punishWrongIDAndName: false },
        visibility
    );
    const debugLines: string[] = logger.debug.mock.calls.map((c: unknown[]) => String(c[0]));
    const countLine = debugLines.find(l => l.includes("formFieldCountForAutofill")) ?? "";
    const denominator = Number(/formFieldCountForAutofill: (\d+)/.exec(countLine)?.[1]);
    return { ...result, denominator };
}

describe("auto-fill field match ratio and hidden fields", () => {
    it("does not mark a plain username and password form as a low ratio", () => {
        const result = score([], { password: [true], other: [true] });
        expect(result.lowFieldMatchRatio).toBe(false);
        expect(result.denominator).toBe(2);
    });

    it("ignores hidden text fields so the same form is still not a low ratio", () => {
        const result = score(["hp1", "captcha", "hp2"], {
            password: [true],
            other: [true, false, false, false]
        });
        expect(result.lowFieldMatchRatio).toBe(false);
        expect(result.denominator).toBe(2);
    });

    it("falls back to counting all fields when every countable field is reported hidden", () => {
        const result = score(["hp1", "captcha", "hp2"], {
            password: [false],
            other: [false, false, false, false]
        });
        expect(result.denominator).toBe(5);
        expect(result.lowFieldMatchRatio).toBe(true);
    });
});
