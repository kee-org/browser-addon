// Opens the toolbar popup from code, with one retry. chrome.action.openPopup() rejects while the
// browser shows a popup of its own over the page, such as Firefox's form history dropdown under the
// field the user has just clicked (the field icon click focuses the field, which is what shows it).
// So when the first attempt fails, the page frames are asked to blur their focused text field (which
// closes such a dropdown), and the popup is opened again a moment later. Only then does the caller's
// fallback run. Firefox 149+ and Chromium 127+ need no user gesture for openPopup, so the retry can
// wait. (The caller may look up the tab's window before the first attempt for the same reason.)
// No kee import here, so the logic can be tested on its own.

// How long to wait after asking the page to blur its field before trying again. Long enough for the
// message to reach the page and for the browser to close its dropdown.
export const POPUP_RETRY_DELAY_MS = 300;

export interface PopupOpenerDeps {
    // chrome.action.openPopup, or undefined where the browser does not have it
    openPopup: (() => Promise<unknown> | void) | undefined;
    // Asks the page to close whatever the browser shows over it. Must not throw.
    dismissPageOverlays: () => void;
    // Called once, with the reason, when the popup could not be opened
    fallback: (reason: unknown) => void;
    // Progress messages. A failed first attempt is "warn", the rest "debug".
    log?: (message: string, level: "debug" | "warn") => void;
    delayMs?: number;
}

// Must be called in the same turn as the user's click or key press: the first attempt happens before
// any await, for browsers that still want a user gesture.
export function openPopupWithRetry(deps: PopupOpenerDeps): Promise<boolean> {
    const { openPopup, dismissPageOverlays, fallback } = deps;
    const log = deps.log ?? (() => undefined);
    const delayMs = deps.delayMs ?? POPUP_RETRY_DELAY_MS;
    if (!openPopup) {
        fallback("not supported by this browser");
        return Promise.resolve(false);
    }
    log("Opening the Kee popup (attempt 1)", "debug");
    let first: Promise<unknown>;
    try {
        const opened = openPopup();
        if (!opened) {
            // A browser that has the function but not the promise form cannot tell us whether it worked
            return Promise.resolve(true);
        }
        first = Promise.resolve(opened);
    } catch (e) {
        first = Promise.reject(e);
    }
    return first.then(
        () => {
            log("The Kee popup opened (attempt 1)", "debug");
            return true;
        },
        async firstReason => {
            log(
                `Could not open the Kee popup (attempt 1): ${firstReason}. Blurring the page's focused field and trying again.`,
                "warn"
            );
            try {
                dismissPageOverlays();
            } catch {
                // nothing to dismiss; the retry may still work
            }
            await new Promise(resolve => setTimeout(resolve, delayMs));
            try {
                log("Opening the Kee popup (attempt 2)", "debug");
                await openPopup();
                log("The Kee popup opened (attempt 2)", "debug");
                return true;
            } catch (secondReason) {
                fallback(secondReason ?? firstReason);
                return false;
            }
        }
    );
}
