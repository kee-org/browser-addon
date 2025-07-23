/*
  Element visibility for form detection and filling. These are DOM/CSSOM reads with no caching.
  Callers that evaluate many elements in one scan should memoise the results (see FormUtils).
*/

import { parentElementAcrossShadow } from "./shadowDom";

// clip: rect(0 0 0 0) and its px/comma variants, as used by "visually hidden" CSS patterns
const ALL_ZERO_CLIP_RECT = /^rect\(\s*0(px)?[\s,]+0(px)?[\s,]+0(px)?[\s,]+0(px)?\s*\)$/;
const HIDING_CLIP_PATH = /^(inset\(\s*50%\s*\)|circle\(\s*0(px)?(\s|\)))/;
const CLIPPING_OVERFLOW = new Set(["hidden", "clip"]);

function isScreenReaderOnlyStyle(style: CSSStyleDeclaration): boolean {
    if (
        (style.position === "absolute" || style.position === "fixed") &&
        ALL_ZERO_CLIP_RECT.test(style.clip)
    ) {
        return true;
    }
    return HIDING_CLIP_PATH.test(style.clipPath || style.getPropertyValue("clip-path"));
}

// Entirely left of or above the document's origin: the user can't scroll to it.
// getBoundingClientRect is viewport-relative, so add the scroll offset to get document coordinates.
// The edges are compared strictly so that a zero-width box sitting exactly on the origin is not off-page.
function isOffPage(rect: DOMRect): boolean {
    return rect.right + window.scrollX < 0 || rect.bottom + window.scrollY < 0;
}

// True if el sits inside a closed <details>, except for the <details> summary itself.
// Also reports whether an ancestor with overflow hidden/clip (not the viewport-level html/body)
// leaves el entirely outside its box, or has no size on an axis. Scroll containers do not clip.
// Both checks share one walk up the ancestor chain. The walk crosses shadow roots to their hosts,
// so a shadow-hosted field inside a collapsed or clipped ancestor is hidden too.
function isHiddenByAncestors(el: Element, rect: DOMRect, position: string): boolean {
    let child: Element = el;
    let node = parentElementAcrossShadow(el);
    while (node) {
        if (
            node.localName === "details" &&
            !(node as HTMLDetailsElement).open &&
            child.localName !== "summary"
        ) {
            return true;
        }

        // Fixed-position elements are not clipped by ancestors' overflow (ignoring transforms)
        // and the viewport-level html/body elements are not clipping boxes for the page.
        if (
            position !== "fixed" &&
            node.localName !== "html" &&
            node.localName !== "body"
        ) {
            const style = window.getComputedStyle(node);
            if (CLIPPING_OVERFLOW.has(style.overflowX) || CLIPPING_OVERFLOW.has(style.overflowY)) {
                const box = node.getBoundingClientRect();
                if (box.width === 0 || box.height === 0) return true;
                if (
                    rect.right <= box.left ||
                    rect.left >= box.right ||
                    rect.bottom <= box.top ||
                    rect.top >= box.bottom
                ) {
                    return true;
                }
            }
        }

        child = node;
        node = parentElementAcrossShadow(node);
    }
    return false;
}

export function isVisible(el: Element): boolean {
    // Browsers that support it (Chrome 121+, Firefox 125+) also cover opacity and CSS visibility
    if (typeof el.checkVisibility === "function") {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    }

    const style = window.getComputedStyle(el);
    if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
    ) {
        return false;
    }
    if (isScreenReaderOnlyStyle(style)) return false;

    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    if (isOffPage(rect)) return false;

    return !isHiddenByAncestors(el, rect, style.position);
}

export function isEditable(el: Element): boolean {
    const field = el as HTMLInputElement;
    return !field.disabled && !field.readOnly && isVisible(el);
}

// Decide whether an automatic fill of a form should be held back because none of its login
// fields (password and username) can be edited by the user. Hidden login forms are a common
// credential-harvesting trick, so we wait for a user interaction that might reveal them.
// User-initiated fills (matched login selections) and explicit UUID-targeted fills are never held back.
export function shouldDeferInvisibleAutofill(request: {
    automated: boolean;
    isMatchedLoginRequest: boolean;
    mustAutoFillForm: boolean;
    loginFieldsEditable: boolean[];
}): boolean {
    if (!request.automated || request.isMatchedLoginRequest || request.mustAutoFillForm) {
        return false;
    }
    // With no login fields to inspect there is nothing to say they are hidden
    if (request.loginFieldsEditable.length === 0) return false;
    return !request.loginFieldsEditable.some(editable => editable);
}
