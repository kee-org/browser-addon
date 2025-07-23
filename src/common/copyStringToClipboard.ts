import { KeeLog } from "./Logger";

// https://issues.chromium.org/issues/40738001
// https://developer.chrome.com/docs/extensions/reference/api/offscreen
// https://issues.chromium.org/issues/40252021

// How long to wait for the offscreen document to say that it has made the copy.
const OFFSCREEN_REPLY_TIMEOUT_MS = 5000;

// Resolves once the text has been handed to the clipboard (true) or every method has failed (false).
// A caller that is about to close its own window (the popup) must wait for this, or the copy is lost.
export async function copyStringToClipboard(value: string): Promise<boolean> {
    // Only Chromium has the offscreen API. Firefox event pages and popups have a DOM of their own
    // and fall through to the standard methods below.
    if (typeof chrome.offscreen?.createDocument === "function") {
        try {
            await mv3ClipboardWorkaround(value);
            return true;
        } catch (e) {
            KeeLog.error("Failed to write to clipboard using MV3 offscreen workaround", e);
        }
    }
    try {
        await navigator.clipboard.writeText(value);
        return true;
    } catch (e) {
        try {
            // Fallback to old textarea hack if required.
            // See https://github.com/kee-org/browser-addon/issues/273
            // and https://bugs.chromium.org/p/chromium/issues/detail?id=874848
            const copyFrom = document.createElement("textarea");
            copyFrom.textContent = value;
            const body = document.getElementsByTagName("body")[0];
            body.appendChild(copyFrom);
            copyFrom.select();
            const copied = document.execCommand("copy");
            body.removeChild(copyFrom);
            if (!copied) {
                KeeLog.error("Failed to write to clipboard using modern API, and the fallback hack was refused");
                return false;
            }
            KeeLog.info("Failed to write to clipboard using modern API so used the fallback hack");
            return true;
        } catch (e2) {
            KeeLog.error("Failed to write to clipboard using modern API and fallback hack", e2);
            return false;
        }
    }
}

async function mv3ClipboardWorkaround(value: string) {
    // Only one offscreen document can exist. It closes itself after each copy, but a second copy
    // can arrive first.
    const existing = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT]
    });
    if (existing.length === 0) {
        await chrome.offscreen.createDocument({
            url: chrome.runtime.getURL("lib/copyToClipboard.html"),
            reasons: [chrome.offscreen.Reason.CLIPBOARD],
            justification: "Required by Chromium to copy text."
        });
    }
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error("The offscreen document did not confirm the copy")),
            OFFSCREEN_REPLY_TIMEOUT_MS
        );
    });
    try {
        const reply = await Promise.race([
            chrome.runtime.sendMessage({
                type: "copy-data-to-clipboard",
                target: "offscreen-doc",
                data: value
            }),
            timeout
        ]);
        if (!reply?.success) throw new Error("The offscreen document could not copy");
    } finally {
        clearTimeout(timer);
    }
}
