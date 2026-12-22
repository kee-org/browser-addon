// The one message the page may get about a conditional sign-in (F3, SI-13, G7). Pure: the frame ports are passed in.
// Only the top frame of the tab gets it, and only a boolean crosses to the page. No other passkey data is ever sent to
// a page port.

import { Action } from "../../common/Action";

export interface PagePort {
    postMessage(message: unknown): void;
}

// The message for a page: the action and whether a credential is available. Nothing else.
export function pageOfferMessage(available: boolean): { action: Action; passkeyOffer: { available: boolean } } {
    return { action: Action.PasskeyOffer, passkeyOffer: { available: available === true } };
}

// Posts the offer to the top frame's port of a tab (the caller passes that port only, so other frames never receive it).
// Never throws: a port that has gone away is simply skipped.
export function sendPageOffer(topFrame: PagePort | undefined, available: boolean): void {
    if (!topFrame) return;
    try {
        topFrame.postMessage(pageOfferMessage(available));
    } catch {
        // The page is gone or reloading; the next offer or the end of the request will say what is current.
    }
}
