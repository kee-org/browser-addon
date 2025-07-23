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
