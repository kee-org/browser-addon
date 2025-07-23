// "Change password" button support for the popup. Plain functions so the Vue component only wires
// them up. The background answers with changePasswordResult (see background/changePassword.ts).
import type { AddonMessage } from "../common/AddonMessage";
import { Action } from "../common/Action";

// The background may need two 5 second requests to a slow site before it answers.
// The change password buttons are hidden until the feature is ready to test and deploy.
export const CHANGE_PASSWORD_UI_ENABLED = false;

export const CHANGE_PASSWORD_TIMEOUT_MS = 20000;

export interface ChangePasswordAnswer {
    changePasswordUrl: string | null;
}

let waiting: { done: (answer: ChangePasswordAnswer | undefined) => void } | undefined;

/** Asks the background for the change-password page of an entry URL. Resolves with undefined when
 * the background does not answer in time. */
export function requestChangePasswordAnswer(
    entryUrl: string,
    send: (msg: AddonMessage) => void,
    timeoutMs: number = CHANGE_PASSWORD_TIMEOUT_MS
): Promise<ChangePasswordAnswer | undefined> {
    return new Promise<ChangePasswordAnswer | undefined>(resolve => {
        const request = {
            done: (answer: ChangePasswordAnswer | undefined) => {
                clearTimeout(timer);
                if (waiting === request) waiting = undefined;
                resolve(answer);
            }
        };
        // Only one lookup is waited for at a time. An older one gives up now.
        waiting?.done(undefined);
        const timer = setTimeout(() => request.done(undefined), timeoutMs);
        waiting = request;
        try {
            send({ action: Action.FindChangePasswordUrl, url: entryUrl } as AddonMessage);
        } catch (e) {
            request.done(undefined);
        }
    });
}

/** Called with every changePasswordResult the popup receives. */
export function deliverChangePasswordResult(answer: ChangePasswordAnswer): boolean {
    if (!waiting) return false;
    waiting.done(answer);
    return true;
}

export function isHttpUrl(url: string | null | undefined): url is string {
    if (!url) return false;
    try {
        const protocol = new URL(url).protocol;
        return protocol === "https:" || protocol === "http:";
    } catch (e) {
        return false;
    }
}

/** The first URL of an entry that Kee can open in a tab, or null. */
export function firstHttpUrl(urls: string[] | undefined | null): string | null {
    return (urls ?? []).find(u => isHttpUrl(u)) ?? null;
}

export interface ChangePasswordFlowDeps {
    send: (msg: AddonMessage) => void;
    timeoutMs?: number;
}

/**
 * The URL to open for "Change password" on an entry. Uses the site's change-password page when
 * one is found, and the entry's own URL otherwise.
 */
export async function resolveChangePasswordTarget(
    entryUrl: string,
    deps: ChangePasswordFlowDeps
): Promise<string> {
    const answer = await requestChangePasswordAnswer(entryUrl, deps.send, deps.timeoutMs);
    const url = answer?.changePasswordUrl;
    return isHttpUrl(url) ? url : entryUrl;
}
