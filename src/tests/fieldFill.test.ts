// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    currentContextTarget,
    fillContextTarget,
    fillElement,
    forgetContextTarget,
    isFillableTarget,
    rememberContextTarget,
    trackContextMenuTargets
} from "../page/fieldFill";

const SECRET = "SECRET-GENERATED-4c1d";

function input(type: string, attrs: Record<string, string | boolean> = {}): HTMLInputElement {
    const el = document.createElement("input");
    if (type) el.setAttribute("type", type);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === true) el.setAttribute(k, "");
        else el.setAttribute(k, v as string);
    }
    document.body.appendChild(el);
    return el;
}

function countEvents(el: Element) {
    const counts = { input: 0, change: 0 };
    el.addEventListener("input", () => counts.input++);
    el.addEventListener("change", () => counts.change++);
    return counts;
}

describe("isFillableTarget", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it.each(["text", "password", "email", "search", "tel", "url"])("accepts an input of type %s", type => {
        expect(isFillableTarget(input(type))).toBe(true);
    });

    it("accepts an input with no type attribute (text)", () => {
        const el = document.createElement("input");
        document.body.appendChild(el);
        expect(isFillableTarget(el)).toBe(true);
    });

    it.each(["number", "hidden", "checkbox", "radio", "file", "button", "submit", "date", "range", "color"])(
        "rejects an input of type %s",
        type => {
            expect(isFillableTarget(input(type))).toBe(false);
        }
    );

    it("accepts a textarea", () => {
        const area = document.createElement("textarea");
        document.body.appendChild(area);
        expect(isFillableTarget(area)).toBe(true);
    });

    it("rejects disabled and readonly inputs and textareas", () => {
        expect(isFillableTarget(input("text", { disabled: true }))).toBe(false);
        expect(isFillableTarget(input("text", { readonly: true }))).toBe(false);
        const area = document.createElement("textarea");
        area.readOnly = true;
        document.body.appendChild(area);
        expect(isFillableTarget(area)).toBe(false);
    });

    it("rejects a detached element", () => {
        const el = document.createElement("input");
        expect(isFillableTarget(el)).toBe(false);
    });

    it("rejects a non-input target and null", () => {
        const div = document.createElement("div");
        document.body.appendChild(div);
        expect(isFillableTarget(div)).toBe(false);
        expect(isFillableTarget(null)).toBe(false);
        expect(isFillableTarget(undefined)).toBe(false);
    });
});

describe("fillElement", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    it("sets the value, fires input and change once each, and focuses the field", () => {
        const el = input("password");
        const counts = countEvents(el);
        expect(fillElement(el, SECRET)).toBe("filled");
        expect(el.value).toBe(SECRET);
        expect(counts).toEqual({ input: 1, change: 1 });
        expect(document.activeElement).toBe(el);
    });

    it("dispatches bubbling, composed events", () => {
        const el = input("text");
        const seen: { type: string; bubbles: boolean; composed: boolean }[] = [];
        document.body.addEventListener("input", e => seen.push({ type: e.type, bubbles: e.bubbles, composed: e.composed }));
        document.body.addEventListener("change", e => seen.push({ type: e.type, bubbles: e.bubbles, composed: e.composed }));
        fillElement(el, SECRET);
        expect(seen).toEqual([
            { type: "input", bubbles: true, composed: true },
            { type: "change", bubbles: true, composed: true }
        ]);
    });

    it("writes through the native setter when the instance value property is overridden (controlled input)", () => {
        // A framework such as React wraps the value on the instance and keeps its own copy.
        const el = input("text");
        let tracked = "";
        Object.defineProperty(el, "value", {
            configurable: true,
            get: () => tracked,
            set: (v: string) => {
                tracked = "framework:" + v;
            }
        });
        const counts = countEvents(el);
        expect(fillElement(el, SECRET)).toBe("filled");
        // The instance setter was bypassed, so the DOM value holds the exact password.
        expect(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").get.call(el)).toBe(SECRET);
        expect(tracked).toBe("");
        expect(counts.input).toBe(1);
    });

    it("fills a textarea", () => {
        const area = document.createElement("textarea");
        document.body.appendChild(area);
        expect(fillElement(area, SECRET)).toBe("filled");
        expect(area.value).toBe(SECRET);
    });

    it("fills a field inside an open shadow root", () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const root = host.attachShadow({ mode: "open" });
        const el = document.createElement("input");
        root.appendChild(el);
        const counts = countEvents(el);
        expect(fillElement(el, SECRET)).toBe("filled");
        expect(el.value).toBe(SECRET);
        expect(counts.input).toBe(1);
    });

    it("rejects hidden, disabled, readonly and detached fields without touching them", () => {
        const hidden = input("hidden");
        expect(fillElement(hidden, SECRET)).toBe("not-fillable");
        expect(hidden.value).toBe("");

        const disabled = input("text", { disabled: true });
        expect(fillElement(disabled, SECRET)).toBe("not-fillable");
        expect(disabled.value).toBe("");

        const readonly = input("text", { readonly: true });
        expect(fillElement(readonly, SECRET)).toBe("not-fillable");
        expect(readonly.value).toBe("");

        const detached = document.createElement("input");
        expect(fillElement(detached, SECRET)).toBe("not-fillable");
        expect(detached.value).toBe("");
    });

    it("rejects a non-input element", () => {
        const div = document.createElement("div");
        document.body.appendChild(div);
        expect(fillElement(div, SECRET)).toBe("not-fillable");
    });
});

describe("the remembered context target", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        forgetContextTarget();
    });
    afterEach(() => {
        forgetContextTarget();
    });

    it("fills nothing and reports no-target when nothing was remembered", () => {
        expect(fillContextTarget(SECRET)).toBe("no-target");
    });

    it("fills the remembered element and forgets it on request", () => {
        const el = input("text");
        rememberContextTarget(el);
        expect(currentContextTarget()).toBe(el);
        expect(fillContextTarget(SECRET)).toBe("filled");
        expect(el.value).toBe(SECRET);
        forgetContextTarget();
        expect(fillContextTarget(SECRET)).toBe("no-target");
    });

    it("reports not-fillable when the remembered field has been removed from the page or made readonly", () => {
        const el = input("text");
        rememberContextTarget(el);
        el.remove();
        expect(fillContextTarget(SECRET)).toBe("not-fillable");
        expect(el.value).toBe("");

        const ro = input("text");
        rememberContextTarget(ro);
        ro.readOnly = true;
        expect(fillContextTarget(SECRET)).toBe("not-fillable");
        expect(ro.value).toBe("");
    });

    it("records the element of a real contextmenu event, including one inside an open shadow root", () => {
        const stop = trackContextMenuTargets(document);
        const plain = input("text");
        plain.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true }));
        expect(currentContextTarget()).toBe(plain);

        const host = document.createElement("div");
        document.body.appendChild(host);
        const root = host.attachShadow({ mode: "open" });
        const shadowInput = document.createElement("input");
        root.appendChild(shadowInput);
        shadowInput.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true }));
        expect(currentContextTarget()).toBe(shadowInput);
        expect(fillContextTarget(SECRET)).toBe("filled");
        expect(shadowInput.value).toBe(SECRET);
        stop();
    });

    it("stops recording after the returned stop function is called", () => {
        const stop = trackContextMenuTargets(document);
        const el = input("text");
        stop();
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, composed: true }));
        expect(currentContextTarget()).toBeNull();
    });
});
