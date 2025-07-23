// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { blurFocusedField, currentContextTarget, rememberContextTarget } from "../page/fieldFill";

afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

function focused(tag: "input" | "textarea" | "button") {
    const el = document.createElement(tag);
    document.body.appendChild(el);
    el.focus();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    return el;
}

describe("blurFocusedField", () => {
    it("blurs a focused input", () => {
        const el = focused("input");
        expect(blurFocusedField(document)).toBe(true);
        expect(document.activeElement).not.toBe(el);
    });

    it("blurs a focused textarea", () => {
        focused("textarea");
        expect(blurFocusedField(document)).toBe(true);
    });

    it("leaves other focused elements alone", () => {
        const el = focused("button");
        expect(blurFocusedField(document)).toBe(false);
        expect(document.activeElement).toBe(el);
    });

    it("does nothing in a frame that does not have focus", () => {
        const el = focused("input");
        vi.spyOn(document, "hasFocus").mockReturnValue(false);
        expect(blurFocusedField(document)).toBe(false);
        expect(document.activeElement).toBe(el);
    });

    it("blurs a field focused inside an open shadow root", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const inner = document.createElement("input");
        host.attachShadow({ mode: "open" }).appendChild(inner);
        inner.focus();
        vi.spyOn(document, "hasFocus").mockReturnValue(true);
        expect(blurFocusedField(document)).toBe(true);
        expect(host.shadowRoot.activeElement).toBeNull();
    });

    it("keeps the remembered field for a later Insert", () => {
        const el = focused("input");
        rememberContextTarget(el);
        blurFocusedField(document);
        expect(currentContextTarget()).toBe(el);
    });
});
