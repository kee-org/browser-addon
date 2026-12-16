// The page frame a popup was given the matched entries of. A fill is only sent when the frame still
// holds the very same page, so that a navigation or reload between opening the popup and choosing an
// entry cannot send the fill to another page. No kee import here, so it can be tested on its own.

export interface PopupGivenFrame {
    tabId: number;
    frameId: number;
    // The page's port object when the popup connected
    pagePort: object;
}

export type FillCheck = { ok: true } | { ok: false; reason: string };

// current is the port that the popup's tab holds now for the requested frame.
export function checkFillTarget(
    given: PopupGivenFrame | undefined,
    requestedFrameId: number | undefined,
    current: object | undefined
): FillCheck {
    if (!given) return { ok: false, reason: "the popup was not given any page's entries" };
    if ((requestedFrameId || 0) !== given.frameId) return { ok: false, reason: "a different frame than the popup was given" };
    if (!current) return { ok: false, reason: "the page is no longer there" };
    if (current !== given.pagePort) return { ok: false, reason: "the page changed after the popup opened" };
    return { ok: true };
}

// What Kee remembers about one connected popup page
export interface PopupPortInfo {
    // Set for a floating popup that claimed its launch token
    floatingTabId?: number;
    given?: PopupGivenFrame;
}
