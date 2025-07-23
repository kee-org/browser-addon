// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
    SHADOW_WALK_BUDGET_MS,
    deepActiveElement,
    findInputsInOpenShadowRoots,
    findOpenShadowRoots,
    isComposedAncestor,
    isHostedInForm,
    parentElementAcrossShadow
} from "../page/shadowDom";
import { FormUtils } from "../page/formsUtils";

// Each test builds its own tree in document.body.
afterEach(() => {
    document.body.innerHTML = "";
});

// An open shadow host whose shadow root holds the given markup.
function host(tag: string, shadowHtml: string, mode: ShadowRootMode = "open"): HTMLElement {
    const el = document.createElement(tag);
    el.attachShadow({ mode }).innerHTML = shadowHtml;
    return el;
}

describe("findOpenShadowRoots", () => {
    it("finds the open shadow roots under a node, including nested ones", () => {
        const outer = host("outer-host", "<inner-host></inner-host>");
        const inner = outer.shadowRoot.querySelector("inner-host") as HTMLElement;
        inner.attachShadow({ mode: "open" }).innerHTML = "<input>";
        document.body.appendChild(outer);

        const scan = findOpenShadowRoots(document);
        expect(scan.truncated).toBe(false);
        expect(scan.roots).toHaveLength(2);
        expect(scan.roots).toContain(outer.shadowRoot);
        expect(scan.roots).toContain(inner.shadowRoot);
    });

    it("does not find closed shadow roots", () => {
        document.body.appendChild(host("closed-host", "<input>", "closed"));
        const scan = findOpenShadowRoots(document);
        expect(scan.roots).toHaveLength(0);
    });

    it("includes the shadow root of the node it starts from", () => {
        const el = host("start-host", "<input>");
        expect(findOpenShadowRoots(el).roots).toEqual([el.shadowRoot]);
    });

    it("returns the roots found so far and reports truncation when the budget runs out", () => {
        // The clock advances 1000 ms on every read, so the 5000 ms budget runs out after a few
        // checks. The early host is found before that, the late one is never reached.
        const container = document.createElement("div");
        document.body.appendChild(container);
        container.appendChild(host("early-host", "<input>"));
        for (let i = 0; i < 20000; i++) container.appendChild(document.createElement("span"));
        container.appendChild(host("late-host", "<input>"));

        let ticks = 0;
        const scan = findOpenShadowRoots(document, { now: () => (ticks += 1000) });
        expect(scan.truncated).toBe(true);
        expect(scan.roots).toHaveLength(1);
        expect((scan.roots[0].host as HTMLElement).localName).toBe("early-host");
    });

    it("does not truncate when the clock never passes the budget", () => {
        document.body.appendChild(host("plain-host", "<input>"));
        const scan = findOpenShadowRoots(document, { now: () => 0, budgetMs: 0 });
        expect(scan.truncated).toBe(false);
        expect(scan.roots).toHaveLength(1);
    });

    it("walks a large tree with a few shadow roots well within the default budget", () => {
        const container = document.createElement("div");
        const fragment = document.createDocumentFragment();
        for (let i = 0; i < 20000; i++) {
            const el = document.createElement("div");
            if (i % 5000 === 0) el.attachShadow({ mode: "open" }).innerHTML = "<input>";
            fragment.appendChild(el);
        }
        container.appendChild(fragment);
        document.body.appendChild(container);

        const started = performance.now();
        const scan = findOpenShadowRoots(document);
        const elapsed = performance.now() - started;

        expect(scan.truncated).toBe(false);
        expect(scan.roots).toHaveLength(4);
        expect(elapsed).toBeLessThan(SHADOW_WALK_BUDGET_MS);
    });
});

describe("findInputsInOpenShadowRoots", () => {
    it("returns the inputs and selects in open shadow roots, and not light-DOM controls", () => {
        document.body.innerHTML = "<input id=\"light\">";
        const outer = host("outer-host", "<input id=\"a\"><select id=\"b\"></select>");
        document.body.appendChild(outer);
        const scan = findInputsInOpenShadowRoots(document);
        expect(scan.truncated).toBe(false);
        expect(scan.inputs.map(i => i.id)).toEqual(["a", "b"]);
    });
});

describe("isHostedInForm", () => {
    it("is true for a shadow control whose host is inside a light-DOM form", () => {
        const form = document.createElement("form");
        const login = host("login-host", "<input>");
        form.appendChild(login);
        document.body.appendChild(form);
        expect(isHostedInForm(login.shadowRoot.querySelector("input"))).toBe(true);
    });

    it("is true when the host is inside a form through nested shadow roots", () => {
        const form = document.createElement("form");
        const outer = host("outer-host", "<inner-host></inner-host>");
        form.appendChild(outer);
        document.body.appendChild(form);
        const inner = outer.shadowRoot.querySelector("inner-host") as HTMLElement;
        inner.attachShadow({ mode: "open" }).innerHTML = "<input>";
        expect(isHostedInForm(inner.shadowRoot.querySelector("input"))).toBe(true);
    });

    it("is false for a shadow control whose host is outside any light-DOM form", () => {
        const login = host("login-host", "<input>");
        document.body.appendChild(login);
        expect(isHostedInForm(login.shadowRoot.querySelector("input"))).toBe(false);
    });

    it("is false when the only form is inside a shadow root", () => {
        const outer = host("outer-host", "<form><inner-host></inner-host></form>");
        document.body.appendChild(outer);
        const inner = outer.shadowRoot.querySelector("inner-host") as HTMLElement;
        inner.attachShadow({ mode: "open" }).innerHTML = "<input>";
        expect(isHostedInForm(inner.shadowRoot.querySelector("input"))).toBe(false);
    });

    it("is false for a light-DOM control", () => {
        const form = document.createElement("form");
        form.innerHTML = "<input id=\"x\">";
        document.body.appendChild(form);
        expect(isHostedInForm(form.querySelector("input"))).toBe(false);
    });
});

describe("shadow boundary helpers", () => {
    it("parentElementAcrossShadow returns the host for the top element of a shadow root", () => {
        const el = host("plain-host", "<div><input></div>");
        document.body.appendChild(el);
        const div = el.shadowRoot.querySelector("div");
        expect(div.parentElement).toBeNull();
        expect(parentElementAcrossShadow(div)).toBe(el);
        expect(parentElementAcrossShadow(el)).toBe(document.body);
        expect(parentElementAcrossShadow(document.documentElement)).toBeNull();
    });

    it("isComposedAncestor counts a shadow host as an ancestor of its shadow tree", () => {
        const el = host("plain-host", "<input>");
        document.body.appendChild(el);
        const input = el.shadowRoot.querySelector("input");
        expect(isComposedAncestor(el, input)).toBe(true);
        expect(isComposedAncestor(document.body, input)).toBe(true);
        expect(isComposedAncestor(input, el)).toBe(false);
        expect(el.contains(input)).toBe(false);
    });

    it("deepActiveElement returns the focused control inside a shadow root", () => {
        const el = host("plain-host", "<input id=\"pw\">");
        document.body.appendChild(el);
        const input = el.shadowRoot.querySelector("input");
        input.focus();
        expect(document.activeElement).toBe(el);
        expect(deepActiveElement(document)).toBe(input);
    });
});

describe("FormUtils.getFormFields with shadow controls", () => {
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as any;

    it("adds the controls of shadow roots hosted in the form, and not those of other shadow roots", () => {
        const form = document.createElement("form");
        form.appendChild(host("in-form-host", "<input type=\"text\" name=\"user\"><input type=\"password\" name=\"pw\">"));
        document.body.appendChild(form);
        document.body.appendChild(host("outside-host", "<input type=\"password\" name=\"other\">"));

        const formUtils = new FormUtils(logger);
        const result = formUtils.getFormFields(form, false, 50);
        const names = [...result.otherFields, ...result.pwFields].map(f => f.DOMelement.getAttribute("name"));
        expect(names.sort()).toEqual(["pw", "user"]);
    });

    it("finds the shadow roots itself for a submission when no roots are passed", () => {
        const form = document.createElement("form");
        form.appendChild(host("in-form-host", "<input type=\"password\" name=\"pw\" value=\"secret\">"));
        document.body.appendChild(form);

        const result = new FormUtils(logger).getFormFields(form, true, 50);
        expect(result.pwFields.map(f => f.DOMelement.getAttribute("name"))).toEqual(["pw"]);
    });
});
