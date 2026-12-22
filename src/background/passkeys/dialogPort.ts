// Consent-window port rules (PASSKEYS_PLAN SI-7, F-01, 6.6). Pure: the sender facts are passed in.
// The window that presents the one-time token is the only sender whose messages count.

export interface ConsentSenderFacts {
    id?: string;
    url?: string;
    frameId?: number;
    tab?: { windowId?: number };
}

export interface ConsentWindowExpectation {
    runtimeId: string;
    windowId: number | null;
    // chrome.runtime.getURL("dist/dialogs/passkeyConsent.html"), without a query or fragment.
    pageUrl: string;
}

// True when the sender is the consent window the background created for this request: our extension,
// the top frame, the request's window id, and the exact consent page URL (the fragment is ignored).
export function isConsentWindowSender(sender: ConsentSenderFacts | undefined, expected: ConsentWindowExpectation): boolean {
    if (!sender || expected.windowId === null) return false;
    if (sender.id !== expected.runtimeId || sender.frameId !== 0) return false;
    if (sender.tab?.windowId !== expected.windowId) return false;
    if (typeof sender.url !== "string") return false;
    try {
        const url = new URL(sender.url);
        url.hash = "";
        return url.toString() === expected.pageUrl;
    } catch {
        return false;
    }
}

// Where a request's consent page is shown (PASSKEYS_V2 section 4.1): the toolbar popup of the request's tab,
// or a popup window Kee created. Each surface is recognised by different sender facts, and a request
// accepts only its own surface.
export type ConsentSurface = { kind: "popup" } | { kind: "window"; windowId: number };

export interface ConsentSurfaceExpectation {
    runtimeId: string;
    // chrome.runtime.getURL("dist/dialogs/passkeyConsent.html"), without a query or fragment.
    pageUrl: string;
    // null until the request has shown its consent page.
    surface: ConsentSurface | null;
}

function isExactPageUrl(sender: ConsentSenderFacts, pageUrl: string): boolean {
    if (typeof sender.url !== "string") return false;
    try {
        const url = new URL(sender.url);
        url.hash = "";
        return url.toString() === pageUrl;
    } catch {
        return false;
    }
}

// True when the sender is the consent page of this request, on the request's own surface:
// - window: the top frame of the window Kee created (tab.windowId is that window);
// - popup: the extension's action popup. Chrome gives an action popup no tab; the top frame is frame 0,
//   or the browser reports no frame id at all. A tab sender can therefore never pass as a popup.
// A popup sender never passes for a window request, and a window sender never passes for a popup one.
// The one-time token in the hello message is checked separately (PasskeyManager.onHello).
export function isConsentSurfaceSender(sender: ConsentSenderFacts | undefined, expected: ConsentSurfaceExpectation): boolean {
    if (!sender || !expected.surface) return false;
    if (sender.id !== expected.runtimeId) return false;
    if (!isExactPageUrl(sender, expected.pageUrl)) return false;
    if (expected.surface.kind === "window") {
        return sender.frameId === 0 && sender.tab?.windowId === expected.surface.windowId;
    }
    return sender.tab === undefined && (sender.frameId === undefined || sender.frameId === 0);
}
