// Puts a value into the field the user right-clicked (or the focused field, for the keyboard
// command). Only the page's own DOM is touched here; the value is never stored or logged.
import type { InsertResult } from "../common/insertResult";
import { deepActiveElement } from "./shadowDom";

// Input types that take free text. number, date, checkbox, file, button and the rest are excluded.
const TEXT_INPUT_TYPES = new Set(["text", "password", "email", "search", "tel", "url"]);

export type FillableElement = HTMLInputElement | HTMLTextAreaElement;

// True for an editable text-like input or textarea that is still in a document.
export function isFillableTarget(el: Element | null | undefined): el is FillableElement {
    if (!el || !el.isConnected) return false;
    if (el.tagName === "TEXTAREA") {
        const area = el as HTMLTextAreaElement;
        return !area.disabled && !area.readOnly;
    }
    if (el.tagName === "INPUT") {
        const input = el as HTMLInputElement;
        return TEXT_INPUT_TYPES.has(input.type) && !input.disabled && !input.readOnly;
    }
    return false;
}

// The native value setter, so that a framework's own instance property (React and Vue track the
// value through one) is bypassed and the input event that follows is seen as a real change.
function nativeValueSetter(el: FillableElement): (value: string) => void {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    return (value: string) => descriptor.set.call(el, value);
}

// Sets the value of a fillable element and fires input and change, as a user edit would.
export function fillElement(el: Element | null | undefined, value: string): InsertResult {
    if (!isFillableTarget(el)) return "not-fillable";
    el.focus();
    nativeValueSetter(el)(value);
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return "filled";
}

// The element last right-clicked (or focused for the keyboard command) in this frame. A WeakRef, so
// the page keeps no strong reference to a node it may remove.
let contextTarget: WeakRef<Element> | null = null;

export function rememberContextTarget(el: Element | null): void {
    contextTarget = el ? new WeakRef(el) : null;
}

export function forgetContextTarget(): void {
    contextTarget = null;
}

export function currentContextTarget(): Element | null {
    return contextTarget?.deref() ?? null;
}

// Fills the remembered element. "no-target" when nothing was remembered or it has been collected.
export function fillContextTarget(value: string): InsertResult {
    const el = currentContextTarget();
    if (!el) return "no-target";
    return fillElement(el, value);
}

// Remembers the element of every contextmenu event (composedPath()[0] reaches inside open shadow
// roots). Returns the function that removes the listener.
export function trackContextMenuTargets(doc: Document): () => void {
    const listener = (event: Event) => {
        const target = event.composedPath()[0];
        rememberContextTarget(target instanceof Element ? target : null);
    };
    doc.addEventListener("contextmenu", listener, true);
    return () => doc.removeEventListener("contextmenu", listener, true);
}

// Blurs the focused text field of this frame, which closes any dropdown the browser shows under it
// (form history, for example). That dropdown stops the Kee popup from opening. The remembered
// context target is left alone, so a later Insert still finds the field. Returns whether a field
// was blurred.
export function blurFocusedField(doc: Document): boolean {
    if (!doc.hasFocus()) return false;
    const el = deepActiveElement(doc);
    if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return false;
    (el as HTMLElement).blur();
    return true;
}
