// Derives the origin of a passkey request from the browser-reported sender of the bridge port
// (PASSKEYS_PLAN.md 8.1, SI-1). Pure: the sender is passed in, nothing is read from a message body
// for a decision. Only top-level (frame 0) documents are handled in v1 (F-06).

// The subset of chrome.runtime.MessageSender that is used. Browser-set fields only.
export interface SenderLike {
    id?: string;
    url?: string;
    origin?: string;
    frameId?: number;
    documentId?: string;
    documentLifecycle?: string;
    tab?: { id?: number; windowId?: number; active?: boolean };
}

// Hints sent by the isolated script. They may only make Kee more restrictive (SI-1).
export interface HintsLike {
    docOrigin: string;
    focused: boolean;
    visible: boolean;
    isTop: boolean;
    prerendering: boolean;
}

export interface SenderFacts {
    tabId: number;
    windowId: number | null;
    documentId: string | null;
    origin: string;
}

// Returns the facts of a top-level, active, http(s) document, or null (fall through).
export function originOfSender(sender: SenderLike | undefined, runtimeId: string): SenderFacts | null {
    if (!sender || sender.id !== runtimeId || !sender.tab || typeof sender.tab.id !== "number") return null;
    if (sender.frameId !== 0 || typeof sender.url !== "string") return null;
    if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== "active") return null;
    let url: URL;
    try {
        url = new URL(sender.url);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    if (sender.origin !== undefined && sender.origin !== url.origin) return null;
    const windowId = typeof sender.tab.windowId === "number" ? sender.tab.windowId : null;
    const documentId = typeof sender.documentId === "string" ? sender.documentId : null;
    return { tabId: sender.tab.id, windowId, documentId, origin: url.origin };
}

// The page hints must agree with the browser-derived origin, and the document must be the top
// frame and not prerendered (F-06, F-17). A disagreement falls through.
export function hintsAgree(origin: string, hints: HintsLike): boolean {
    return hints.docOrigin === origin && hints.isTop === true && hints.prerendering !== true;
}

// The tab must be the active tab of its window and the document visible and focused (9.2).
export function tabIsForegroundAndFocused(sender: SenderLike, hints: HintsLike): boolean {
    return hints.focused === true && hints.visible === true && sender.tab?.active !== false;
}
