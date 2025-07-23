// @vitest-environment jsdom
// Smoke test proving the per-file jsdom opt-in works. Other test files stay on the default
// node environment unless they carry the same first-line comment.
import { describe, expect, it } from "vitest";

describe("jsdom environment", () => {
    it("provides a DOM document and element APIs", () => {
        const el = document.createElement("div");
        el.innerHTML = "<span class=\"kee\">ok</span>";
        expect(el.querySelector(".kee")?.textContent).toBe("ok");
        expect(document.body).toBeTruthy();
    });
});
