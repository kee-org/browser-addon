// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isEditable, isVisible, shouldDeferInvisibleAutofill } from "../page/visibility";
import { FormUtils } from "../page/formsUtils";

// jsdom has no layout or cascade, so computed styles and boxes are stubbed per element.
// Anything not stubbed is a visible 100x20 box with default styling.
const styles = new Map<Element, Record<string, string>>();
const boxes = new Map<Element, Partial<DOMRect>>();
const defaultStyle = {
    display: "block",
    visibility: "visible",
    position: "static",
    clip: "auto",
    clipPath: "none",
    overflowX: "visible",
    overflowY: "visible"
};

function rectFrom(left: number, top: number, width: number, height: number) {
    return { left, top, width, height, right: left + width, bottom: top + height };
}

function setStyle(el: Element, props: Record<string, string>) {
    styles.set(el, { ...(styles.get(el) ?? {}), ...props });
}

function setBox(el: Element, left: number, top: number, width: number, height: number) {
    boxes.set(el, rectFrom(left, top, width, height));
}

beforeEach(() => {
    styles.clear();
    boxes.clear();
    document.body.innerHTML = "";
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
        const overrides = styles.get(el) ?? {};
        const merged: Record<string, unknown> = { ...defaultStyle, ...overrides };
        return {
            ...merged,
            getPropertyValue: (name: string) => (name === "clip-path" ? merged.clipPath : "")
        } as unknown as CSSStyleDeclaration;
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        return (boxes.get(this) ?? rectFrom(0, 0, 100, 20)) as DOMRect;
    });
});

afterEach(() => {
    vi.restoreAllMocks();
});

function make(html: string): HTMLElement {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = html;
    document.body.appendChild(wrapper);
    return wrapper.firstElementChild as HTMLElement;
}

describe("isVisible", () => {
    it("treats a plain, sized element as visible", () => {
        expect(isVisible(make("<input>"))).toBe(true);
    });

    it("treats display:none, visibility:hidden and visibility:collapse as not visible", () => {
        const none = make("<input>");
        setStyle(none, { display: "none" });
        const hidden = make("<input>");
        setStyle(hidden, { visibility: "hidden" });
        const collapsed = make("<input>");
        setStyle(collapsed, { visibility: "collapse" });
        expect(isVisible(none)).toBe(false);
        expect(isVisible(hidden)).toBe(false);
        expect(isVisible(collapsed)).toBe(false);
    });

    it("uses checkVisibility when the browser provides it, and falls back when it does not", () => {
        const el = make("<input>");
        (el as any).checkVisibility = () => false;
        expect(isVisible(el)).toBe(false);

        const supported = make("<input>");
        const check = vi.fn(() => true);
        (supported as any).checkVisibility = check;
        expect(isVisible(supported)).toBe(true);
        expect(check).toHaveBeenCalledWith({ checkOpacity: true, checkVisibilityCSS: true });
    });

    it("treats screen-reader-only clip rects on absolute or fixed elements as not visible", () => {
        for (const position of ["absolute", "fixed"]) {
            const el = make("<input>");
            setStyle(el, { position, clip: "rect(0px, 0px, 0px, 0px)" });
            expect(isVisible(el)).toBe(false);
        }
        const unsetZeroRect = make("<input>");
        setStyle(unsetZeroRect, { position: "relative", clip: "rect(0px, 0px, 0px, 0px)" });
        expect(isVisible(unsetZeroRect)).toBe(true);
        const nonZeroRect = make("<input>");
        setStyle(nonZeroRect, { position: "absolute", clip: "rect(0px, 10px, 10px, 0px)" });
        expect(isVisible(nonZeroRect)).toBe(true);
    });

    it("treats clip-path inset(50%) and circle(0) as not visible", () => {
        const inset = make("<input>");
        setStyle(inset, { clipPath: "inset(50%)" });
        const circle = make("<input>");
        setStyle(circle, { clipPath: "circle(0px at 50% 50%)" });
        const circleBare = make("<input>");
        setStyle(circleBare, { clipPath: "circle(0)" });
        const none = make("<input>");
        setStyle(none, { clipPath: "circle(40px at 50% 50%)" });
        expect(isVisible(inset)).toBe(false);
        expect(isVisible(circle)).toBe(false);
        expect(isVisible(circleBare)).toBe(false);
        expect(isVisible(none)).toBe(true);
    });

    it("treats elements inside a closed details as not visible, but not its summary", () => {
        const details = make(
            "<details><summary><span>Sign in</span></summary><input></details>"
        ) as HTMLDetailsElement;
        const summary = details.querySelector("summary") as HTMLElement;
        const summaryChild = details.querySelector("span") as HTMLElement;
        const body = details.querySelector("input") as HTMLElement;
        expect(details.open).toBe(false);
        expect(isVisible(body)).toBe(false);
        expect(isVisible(summary)).toBe(true);
        expect(isVisible(summaryChild)).toBe(true);

        details.open = true;
        expect(isVisible(body)).toBe(true);
    });

    it("treats an element outside an overflow:hidden ancestor's box as not visible", () => {
        const wrap = make("<div><input></div>");
        setStyle(wrap, { overflowY: "hidden" });
        setBox(wrap, 0, 0, 300, 50);
        const input = wrap.querySelector("input") as HTMLElement;
        setBox(input, 0, 200, 100, 20);
        expect(isVisible(input)).toBe(false);
    });

    it("treats an element overlapping an overflow:clip ancestor as visible", () => {
        const wrap = make("<div><input></div>");
        setStyle(wrap, { overflowX: "clip" });
        setBox(wrap, 0, 0, 300, 50);
        const input = wrap.querySelector("input") as HTMLElement;
        setBox(input, 0, 40, 100, 20);
        expect(isVisible(input)).toBe(true);
    });

    it("treats an overflow:hidden ancestor with zero height (collapsed accordion) as clipping", () => {
        const accordion = make("<div><input></div>");
        setStyle(accordion, { overflow: "hidden", overflowY: "hidden" });
        setBox(accordion, 0, 0, 300, 0);
        const input = accordion.querySelector("input") as HTMLElement;
        setBox(input, 0, 0, 100, 20);
        expect(isVisible(input)).toBe(false);
    });

    it("does not treat scroll containers (overflow auto/scroll) as clipping", () => {
        const scroller = make("<div><input></div>");
        setStyle(scroller, { overflowY: "auto" });
        setBox(scroller, 0, 0, 300, 50);
        const input = scroller.querySelector("input") as HTMLElement;
        setBox(input, 0, 400, 100, 20);
        expect(isVisible(input)).toBe(true);

        const scrollY = make("<div><input></div>");
        setStyle(scrollY, { overflowY: "scroll" });
        setBox(scrollY, 0, 0, 300, 0);
        expect(isVisible(scrollY.querySelector("input") as HTMLElement)).toBe(true);
    });

    it("ignores overflow on html and body, which are not clipping boxes for the page", () => {
        const body = document.body;
        setStyle(body, { overflowY: "hidden" });
        setBox(body, 0, 0, 300, 100);
        const input = make("<input>");
        setBox(input, 0, 500, 100, 20);
        expect(isVisible(input)).toBe(true);
    });

    it("does not let overflow ancestors clip a fixed-position element", () => {
        const wrap = make("<div><input></div>");
        setStyle(wrap, { overflowY: "hidden" });
        setBox(wrap, 0, 0, 300, 0);
        const input = wrap.querySelector("input") as HTMLElement;
        setStyle(input, { position: "fixed" });
        setBox(input, 0, 100, 100, 20);
        expect(isVisible(input)).toBe(true);
    });

    it("treats an element with zero width and height as not visible", () => {
        const el = make("<input>");
        setBox(el, 0, 0, 0, 0);
        expect(isVisible(el)).toBe(false);

        const thin = make("<input>");
        setBox(thin, 0, 0, 0, 20);
        expect(isVisible(thin)).toBe(true);
    });
});

describe("isVisible for elements positioned before the document origin", () => {
    it("treats a field moved far to the left of the page as not visible", () => {
        const el = make("<input>");
        setBox(el, -9997, 200, 24, 44);
        expect(isVisible(el)).toBe(false);
    });

    it("treats a field above the top of the document as not visible", () => {
        const el = make("<input>");
        setBox(el, 100, -9740, 300, 44);
        expect(isVisible(el)).toBe(false);
    });

    it("treats a field below the fold as visible", () => {
        const el = make("<input>");
        setBox(el, 100, 5000, 300, 44);
        expect(isVisible(el)).toBe(true);
    });

    it("treats a field only partly cut off on the left as visible", () => {
        const el = make("<input>");
        setBox(el, -100, 200, 300, 44);
        expect(isVisible(el)).toBe(true);
    });

    it("uses the scroll offset to decide whether a field is above or left of the document origin", () => {
        const descriptor = Object.getOwnPropertyDescriptor(window, "scrollY");
        Object.defineProperty(window, "scrollY", { value: 1000, configurable: true });
        try {
            // Viewport top -500 is document y 500, which is on the page
            const el = make("<input>");
            setBox(el, 100, -500, 300, 44);
            expect(isVisible(el)).toBe(true);
        } finally {
            if (descriptor) {
                Object.defineProperty(window, "scrollY", descriptor);
            } else {
                delete (window as any).scrollY;
            }
        }
    });

    it("makes isEditable false for a field moved off the page", () => {
        const el = make("<input>");
        setBox(el, -9997, 200, 24, 44);
        expect(isEditable(el)).toBe(false);
    });
});

describe("isEditable", () => {
    it("is true for a visible, enabled, writable field", () => {
        expect(isEditable(make("<input>"))).toBe(true);
    });

    it("is false for disabled or readonly fields", () => {
        expect(isEditable(make("<input disabled>"))).toBe(false);
        expect(isEditable(make("<input readonly>"))).toBe(false);
    });

    it("is false for visible-looking but hidden fields", () => {
        const el = make("<input>");
        setStyle(el, { display: "none" });
        expect(isEditable(el)).toBe(false);
    });
});

describe("FormUtils.isDOMElementVisible cache", () => {
    const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as any;

    it("evaluates each element once until the cache is cleared", () => {
        const input = make("<div><input></div>").querySelector("input") as HTMLElement;
        const utils = new FormUtils(logger);
        const gcs = window.getComputedStyle as unknown as ReturnType<typeof vi.fn>;

        const before = gcs.mock.calls.length;
        expect(utils.isDOMElementVisible(input)).toBe(true);
        const oneEvaluation = gcs.mock.calls.length - before;
        expect(oneEvaluation).toBeGreaterThan(0);

        expect(utils.isDOMElementVisible(input)).toBe(true);
        expect(utils.isDOMElementVisible(input)).toBe(true);
        expect(gcs.mock.calls.length - before).toBe(oneEvaluation);

        const cachedCalls = gcs.mock.calls.length;
        utils.clearVisibilityCache();
        setStyle(input, { display: "none" });
        expect(utils.isDOMElementVisible(input)).toBe(false);
        expect(gcs.mock.calls.length).toBeGreaterThan(cachedCalls);
    });
});

describe("shouldDeferInvisibleAutofill", () => {
    const base = {
        automated: true,
        isMatchedLoginRequest: false,
        mustAutoFillForm: false
    };

    it("defers an automatic fill when no login field is editable", () => {
        expect(
            shouldDeferInvisibleAutofill({ ...base, loginFieldsEditable: [false, false] })
        ).toBe(true);
    });

    it("does not defer when at least one login field is editable", () => {
        expect(
            shouldDeferInvisibleAutofill({ ...base, loginFieldsEditable: [false, true] })
        ).toBe(false);
        expect(shouldDeferInvisibleAutofill({ ...base, loginFieldsEditable: [true] })).toBe(false);
    });

    it("does not defer when there are no login fields to inspect", () => {
        expect(shouldDeferInvisibleAutofill({ ...base, loginFieldsEditable: [] })).toBe(false);
    });

    it("never defers a user-initiated matched login request", () => {
        expect(
            shouldDeferInvisibleAutofill({
                ...base,
                automated: false,
                isMatchedLoginRequest: true,
                loginFieldsEditable: [false]
            })
        ).toBe(false);
    });

    it("never defers an explicit UUID-targeted fill (mustAutoFillForm)", () => {
        expect(
            shouldDeferInvisibleAutofill({
                ...base,
                mustAutoFillForm: true,
                loginFieldsEditable: [false]
            })
        ).toBe(false);
    });

    it("does not defer a non-automated request even without a matched login", () => {
        expect(
            shouldDeferInvisibleAutofill({
                ...base,
                automated: false,
                loginFieldsEditable: [false]
            })
        ).toBe(false);
    });
});

// A field inside an open shadow root is hidden by the light-DOM ancestors of its host, and the walk
// up must not stop at the shadow root's boundary.
describe("isVisible across shadow roots", () => {
    function shadowInput(host: Element): HTMLInputElement {
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = "<input id=\"password\" type=\"password\">";
        return root.querySelector("input") as HTMLInputElement;
    }

    it("treats a shadow field as visible when its host is outside any hiding ancestor", () => {
        const host = make("<shadow-login-form></shadow-login-form>");
        expect(isVisible(shadowInput(host))).toBe(true);
    });

    it("treats a shadow field inside a closed details as not visible, and an open one as visible", () => {
        const details = make("<details><shadow-login-form></shadow-login-form></details>") as HTMLDetailsElement;
        const host = details.querySelector("shadow-login-form") as HTMLElement;
        const input = shadowInput(host);
        expect(isVisible(input)).toBe(false);
        details.open = true;
        expect(isVisible(input)).toBe(true);
    });

    it("treats a shadow field outside an overflow:hidden ancestor's box as not visible", () => {
        const wrap = make("<div><shadow-login-form></shadow-login-form></div>");
        setStyle(wrap, { overflowY: "hidden" });
        setBox(wrap, 0, 0, 300, 50);
        const input = shadowInput(wrap.querySelector("shadow-login-form") as HTMLElement);
        setBox(input, 0, 200, 100, 20);
        expect(isVisible(input)).toBe(false);
    });

    it("treats a shadow field overlapping an overflow:hidden ancestor's box as visible", () => {
        const wrap = make("<div><shadow-login-form></shadow-login-form></div>");
        setStyle(wrap, { overflowY: "hidden" });
        setBox(wrap, 0, 0, 300, 50);
        const input = shadowInput(wrap.querySelector("shadow-login-form") as HTMLElement);
        setBox(input, 0, 40, 100, 20);
        expect(isVisible(input)).toBe(true);
    });
});
