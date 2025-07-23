import { isFirefox } from "webext-detect";
import { KeeLog } from "../common/Logger";
import { configManager } from "../common/ConfigManager";
import { Entry } from "../common/model/Entry";
import { isHiddenByExpiry } from "../common/expiry";
import punycode from "punycode/";
import { kee } from "./KF";
import { networkAuthTrustDecision } from "./networkAuthTrust";

// One unguessable token per dialog window. Messages from the dialog must echo it, so a dialog
// opened for one challenge can never answer or receive the entries of another challenge.
function newDialogToken(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// How long a dialog message may wait for chrome.windows.create() to resolve before it is dropped
const MAX_WINDOW_WAIT_ATTEMPTS = 40;
const WINDOW_WAIT_INTERVAL_MS = 50;

export class NetworkAuth {
    constructor() { }

    public provideCredentialsAsyncBlockingCallback(
        requestDetails: any,
        callback: (response: chrome.webRequest.BlockingResponse) => void
    ) {
        this.provideCredentialsAsync(requestDetails)
            .then(result => callback(result))
            .catch(reason => {
                KeeLog.error("AsyncBlockingCallback promise failed", reason);
                callback({ cancel: false });
            });
    }

    public async provideCredentialsAsync(
        requestDetails: any
    ): Promise<chrome.webRequest.BlockingResponse> {
        KeeLog.debug("Considering handling request ID: " + requestDetails.requestId);

        if (!kee.store.state.connected || kee.store.state.ActiveKeePassDatabaseIndex < 0) {
            return { cancel: false };
        }

        KeeLog.info("Finding credentials for request ID: " + requestDetails.requestId);
        const url = new URL(requestDetails.url);
        url.hostname = punycode.toUnicode(url.hostname);

        const result = await kee.findLogins(
            url.href,
            requestDetails.realm,
            null,
            null,
            null,
            null
        );
        let matchedEntries: Entry[] = [];
        let isError = false;

        try {
            if (result) {
                matchedEntries = result.filter(
                    (entry: Entry) =>
                        Entry.getUsernameField(entry) &&
                        Entry.getPasswordField(entry) &&
                        !isHiddenByExpiry(entry, configManager.current.expiredEntriesMode, Date.now())
                );
            } else {
                isError = true;
            }
        } catch (e) {
            isError = true;
        }

        if (isError || matchedEntries.length <= 0) {
            return { cancel: false };
        }

        // Sub-frame / cross-site challenges may be raised by embedded third-party resources, so
        // they must never be answered automatically. They still reach the dialog below.
        const trust = networkAuthTrustDecision(requestDetails);
        if (!trust.allowed) {
            KeeLog.info(
                "Not auto-submitting credentials for request ID " +
                    requestDetails.requestId +
                    ": " +
                    trust.reason
            );
        }

        if (
            matchedEntries.length === 1 &&
            configManager.current.autoSubmitNetworkAuthWithSingleMatch &&
            trust.allowed
        ) {
            const entry = matchedEntries[0];
            return {
                authCredentials: {
                    username: Entry.getUsernameField(entry).value,
                    password: Entry.getPasswordField(entry).value
                }
            };
        }

        matchedEntries.sort((_e1, e2) => (e2.httpRealm === requestDetails.realm ? 1 : 0));

        // eslint-disable-next-line no-async-promise-executor
        return new Promise<chrome.webRequest.BlockingResponse>(async (resolve, reject) => {
            const token = newDialogToken();
            let wind: chrome.windows.Window;
            let settled = false;

            function settle() {
                settled = true;
                chrome.runtime.onMessage.removeListener(handleMessage);
                chrome.windows.onRemoved.removeListener(declineHandling);
            }

            function handleMessage(request, sender: chrome.runtime.MessageSender) {
                handleDialogMessage(request, sender, 0);
            }

            // attempt counts how many times this message has been deferred while waiting for
            // the dialog window to be created
            function handleDialogMessage(request, sender: chrome.runtime.MessageSender, attempt: number) {
                if (settled) return;
                if (!request || request.token !== token) return;

                if (!wind) {
                    // The dialog can send before chrome.windows.create() has resolved
                    if (attempt < MAX_WINDOW_WAIT_ATTEMPTS) {
                        setTimeout(
                            () => handleDialogMessage(request, sender, attempt + 1),
                            WINDOW_WAIT_INTERVAL_MS
                        );
                    }
                    return;
                }
                if (sender?.tab?.windowId !== wind.id) return;

                switch (request.action) {
                    case "NetworkAuth_ok": {
                        const selectedEntryIndex = request.selectedEntryIndex;
                        if (
                            !Number.isInteger(selectedEntryIndex) ||
                            selectedEntryIndex < 0 ||
                            selectedEntryIndex >= matchedEntries.length
                        ) {
                            KeeLog.warn(
                                "Ignoring invalid entry selection for request ID " +
                                    requestDetails.requestId
                            );
                            return;
                        }
                        const entry = matchedEntries[selectedEntryIndex];
                        KeeLog.debug("Filling request ID: " + requestDetails.requestId);
                        settle();
                        resolve({
                            authCredentials: {
                                username: Entry.getUsernameField(entry).value,
                                password: Entry.getPasswordField(entry).value
                            }
                        });
                        break;
                    }
                    case "NetworkAuth_load": {
                        // Can't use sendResponse() because Mozilla chose to not implement it, contrary to the MDN docs
                        chrome.tabs.sendMessage(sender.tab.id, {
                            action: "NetworkAuth_matchedEntries",
                            entries: matchedEntries,
                            realm: requestDetails.realm,
                            url: url.href,
                            isProxy: requestDetails.isProxy
                        });
                        break;
                    }
                }
            }

            function declineHandling(closingWindowId: number) {
                if (closingWindowId !== wind?.id) return;
                KeeLog.debug("Cancelling request ID: " + requestDetails.requestId);
                settle();
                resolve({ cancel: false });
            }

            chrome.runtime.onMessage.addListener(handleMessage);

            const createData = {
                type: "popup",
                url: "/dist/dialogs/NetworkAuth.html?token=" + token,
                width: 600,
                height: 300
            } as chrome.windows.CreateData;
            try {
                wind = await chrome.windows.create(createData);
                chrome.windows.onRemoved.addListener(declineHandling);
            } catch (e) {
                settle();
                reject(e);
            }
        });
    }

}
