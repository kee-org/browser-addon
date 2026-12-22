/* eslint-disable no-inner-declarations */
import { FormFilling } from "./formFilling";
import { FormUtils } from "./formsUtils";
import { FormSaving } from "./formSaving";
import { describeGeneratorTarget } from "./generatorTarget";
import { blurFocusedField, fillContextTarget, forgetContextTarget, trackContextMenuTargets } from "./fieldFill";
import { KeeLog } from "../common/Logger";
import { configManager } from "../common/ConfigManager";
import type { AddonMessage } from "../common/AddonMessage";
import { Action } from "../common/Action";
import { Port } from "../common/port";
import NonReactiveStore from "../store/NonReactiveStore";
import { Mutation } from "../store/Mutation";
import { findOpenShadowRoots } from "./shadowDom";
import { extensionContextAlive } from "./extensionContext";

/* This orchestrates the main functions of the add-on
on all website pages except those containing a KPRPC server */

// eslint-disable-next-line no-var
var keeDuplicationCount;

if (keeDuplicationCount) {
    if (KeeLog && KeeLog.error) {
        KeeLog.error(
            "Duplicate Kee content script instance detected! Found this many other instances: " +
            keeDuplicationCount
        );
    } else {
        console.error(
            "Duplicate Kee content script instance detected! Found this many other instances: " +
            keeDuplicationCount
        );
    }
} else {
    keeDuplicationCount = 0;
}
// eslint-disable-next-line no-useless-assignment -- pre-existing: each IIFE-bundled instance has its own var so duplicates are never detected
keeDuplicationCount += 1;

let formUtils: FormUtils;
let formFilling: FormFilling;
let formSaving: FormSaving;
let connected = false;
let messagingPortConnectionRetryTimer: number;
let pageShowFired = false;
let configReady = false;
let missingPageShowTimer: number;
let store: NonReactiveStore;
let inputsObserver: MutationObserver;
// Open shadow roots that inputsObserver already watches. Reset on pagehide, when the observer is disconnected.
let observedShadowRoots = new WeakSet<ShadowRoot>();

// Content scripts are injected into non-HTML documents such as SVGs.
// We have no interest in this document if it has no body Node
if (document.body) {
    // Remembers the field of each right-click, for the generator's Insert button.
    trackContextMenuTargets(document);

    inputsObserver = new MutationObserver((mutations, observer) => {
        // If we have already scheduled a rescan recently, no further action required
        if (formFilling.formFinderTimer !== null) return;

        // If we have become disconnected from the main extension (e.g. after an
        // upgrade to a new version) we can force a disconnect to reduce error
        // log noise and potentially mitigate performance impacts of the ongoing
        // observation.
        if (!extensionContextAlive()) {
            KeeLog.debug("we are dead so disconnecting the observer");
            observer.disconnect();
            return;
        }

        // Only proceed if we have a DB to search
        if (!store?.state.connected || store?.state.ActiveKeePassDatabaseIndex < 0) return;

        let rescan = false;
        const interestingNodes = ["form", "input", "select"];
        mutations.forEach(mutation => {
            if (rescan) return;
            if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
                for (const node of mutation.addedNodes) {
                    if (rescan) break;
                    for (let i = 0; i < interestingNodes.length; i++) {
                        const element = node as Element;
                        if (element.querySelector && element.querySelector(interestingNodes[i])) {
                            rescan = true;
                            break;
                        }
                    }
                    // A web component whose form is in its open shadow root has no light-DOM form
                    if (!rescan && node instanceof Element && hostsFormControlsInShadowRoot(node)) {
                        rescan = true;
                    }
                }
            }
        });

        // Schedule a rescan soon. Not immediately, in case a batch of mutations are about to be triggered.
        if (rescan) {
            formFilling.formFinderTimer = window.setTimeout(
                formFilling.findMatchesInThisFrame.bind(formFilling),
                500
            );
        }
    });

    // The body observer does not see mutations inside shadow roots, so each open root that a scan
    // finds is observed as well.
    function observeShadowRoots(roots: ShadowRoot[]) {
        for (const root of roots) {
            if (observedShadowRoots.has(root)) continue;
            observedShadowRoots.add(root);
            inputsObserver.observe(root, { childList: true, subtree: true });
        }
    }

    function hostsFormControlsInShadowRoot(node: Element): boolean {
        return findOpenShadowRoots(node).roots.some(root => root.querySelector("form, input, select"));
    }

    // A click or focus may reveal a hidden login form that we held back from auto-filling.
    // Rescan shortly after such an interaction, using the same timer the MutationObserver uses.
    function onUserInteractionMaybeRevealingForm() {
        if (!formFilling?.hiddenLoginPending) return;
        if (formFilling.formFinderTimer !== null) return;
        formFilling.formFinderTimer = window.setTimeout(
            formFilling.findMatchesInThisFrame.bind(formFilling),
            800
        );
    }

    function matchFinder(uri: string) {
        Port.postMessage({ findMatches: { uri } });
    }

    function fieldHintsFinder(uri: string) {
        Port.postMessage({ fieldHints: { uri } } as AddonMessage);
    }

    function tutorialIntegration() {
        if (window.location.hostname.endsWith("tutorial-addon.kee.pm")) {
            const transferElement = document.createElement("KeeFoxAddonStateTransferElement");
            transferElement.setAttribute(
                "state",
                JSON.stringify({
                    connected: store?.state?.connected || false,
                    version: chrome.runtime.getManifest().version,
                    dbLoaded: store?.state?.KeePassDatabases?.length > 0,
                    sessionNames: store?.state?.KeePassDatabases?.map?.(db =>
                        db.sessionType.toString()
                    ).filter((v, i, a) => a.indexOf(v) === i)
                })
            );
            document.documentElement.appendChild(transferElement);

            const event = new Event("KeeFoxAddonStateTransferEvent", {
                bubbles: true,
                cancelable: false
            });
            transferElement.dispatchEvent(event);
        }
    }

    function onFirstConnect() {
        KeeLog.attachConfig(configManager.current);
        formUtils = new FormUtils(KeeLog);
        formSaving = new FormSaving(Port.raw, KeeLog, formUtils);
        formFilling = new FormFilling(
            store,
            Port.raw,
            formUtils,
            formSaving,
            KeeLog,
            configManager.current,
            matchFinder
        );
        formFilling.onShadowRootsScanned = observeShadowRoots;
        formFilling.fieldHintsFinder = fieldHintsFinder;

        inputsObserver.observe(document.body, { childList: true, subtree: true });
        document.addEventListener("click", onUserInteractionMaybeRevealingForm, true);
        document.addEventListener("focusin", onUserInteractionMaybeRevealingForm, true);

        tutorialIntegration();
    }

    function startup() {
        if (!extensionContextAlive()) {
            KeeLog.debug("extension context is gone, so the messaging port will not be connected");
            return;
        }
        KeeLog.debug("content page starting");

        try {
            connectToMessagingPort();
            if (Port.raw == null) {
                KeeLog.warn("Failed to connect to messaging port. We'll try again later.");
            }
        } catch (ex) {
            if (!extensionContextAlive()) {
                KeeLog.debug("extension context is gone, so the messaging port will not be connected");
                return;
            }
            KeeLog.warn(
                "Failed to connect to messaging port. We'll try again later. Exception message: " +
                ex.message
            );
        }

        messagingPortConnectionRetryTimer = window.setInterval(() => {
            if (!extensionContextAlive()) {
                KeeLog.debug("extension context is gone, so stopping messaging port retries");
                clearInterval(messagingPortConnectionRetryTimer);
                return;
            }
            if (Port.raw == null) {
                KeeLog.info("Messaging port was not established at page startup. Retrying now...");
                try {
                    connectToMessagingPort();
                    if (Port.raw == null) {
                        KeeLog.warn("Failed to connect to messaging port. We'll try again later.");
                    }
                } catch (ex) {
                    if (!extensionContextAlive()) {
                        KeeLog.debug("extension context is gone, so stopping messaging port retries");
                        clearInterval(messagingPortConnectionRetryTimer);
                        return;
                    }
                    KeeLog.warn(
                        "Failed to connect to messaging port. We'll try again later. Exception message: " +
                        ex.message
                    );
                }
            } else {
                clearInterval(messagingPortConnectionRetryTimer);
            }
        }, 5000);

        KeeLog.debug("content page ready");
    }

    function connectToMessagingPort() {
        if (Port.raw) {
            KeeLog.warn(
                "port already set to '" +
                Port.raw.name +
                "'. Skipping startup because it should already be underway but is taking a long time."
            );
            return;
        }
        Port.startup("page");

        store = new NonReactiveStore((mutationPayload: Mutation, _excludedPort) => {
            KeeLog.debug("New page mutation/action being distributed.");
            Port.postMessage({ mutation: mutationPayload } as AddonMessage);
        });
        Port.raw.onMessage.addListener(function (m: AddonMessage) {
            KeeLog.debug("In browser content page script, received message from background script");

            if (m.initialState) {
                store.resetTo(m.initialState);
            }
            if (m.mutation) {
                store.onRemoteMessage(Port.raw, m.mutation);
                return;
            }

            if (!connected) {
                onFirstConnect();
                formFilling.findMatchesInThisFrame();
                connected = true;
            } else if (m.action == Action.DetectForms) {
                if (m.resetState) {
                    // Sometimes the page's store state can be out of sync with the
                    // background - e.g. when the tab has been inactive for some
                    // time. In these cases, we must supply the full state again
                    // before looking for matching entries.
                    store.resetTo(m.resetState);
                }
                formFilling.removeKeeIconFromAllFields();
                formSaving.removeAllSubmitHandlers();
                // The open databases may have changed, so earlier field hints may be stale
                formFilling.resetFieldHints();

                if (store.state.entryUpdateStartedAtTimestamp >= Date.now() - 20000) {
                    formFilling.findMatchesInThisFrame({
                        autofillOnSuccess: false,
                        autosubmitOnSuccess: false
                    });
                } else {
                    formFilling.findMatchesInThisFrame();
                }
            }

            if (m.findMatchesResult) {
                formFilling.findLoginsResultHandler(m.findMatchesResult, m.flowHint);
            }
            if (m.fieldHintsResult) {
                formFilling.fieldHintsResultHandler(m.fieldHintsResult);
            }

            if (m.action == Action.ManualFill && m.selectedEntryIndex != null) {
                formFilling.fillAndSubmit(false, null, m.selectedEntryIndex);
            }

            if (m.action == Action.ResetForms) {
                formFilling.removeKeeIconFromAllFields();
                formSaving.removeAllSubmitHandlers();
            }

            if (m.action == Action.Primary) {
                formFilling.executePrimaryAction();
            }

            // The password generator is shown in the popup. The background asks here which field it is
            // for and whether that field can take the password (the popup then offers Insert).
            if (m.action == Action.QueryGeneratorTarget) {
                Port.postMessage({
                    action: Action.QueryGeneratorTargetResult,
                    generatorTarget: describeGeneratorTarget(m.insertFrom)
                } as AddonMessage);
            }

            // The background could not open the popup, perhaps because of a browser dropdown under
            // the focused field. Blurring the field closes it before the background tries again.
            if (m.action == Action.DismissFieldOverlays) {
                const blurred = blurFocusedField(document);
                KeeLog.debug(
                    "The popup did not open at first. " +
                        (blurred ? "Blurred the focused field." : "No focused field to blur in this frame.")
                );
            }

            // The background's sign-in offer (conditional autofill): one boolean, sent to the top frame only.
            if (m.action == Action.PasskeyOffer && m.passkeyOffer) {
                formFilling?.setSignInOffer(m.passkeyOffer.available === true);
            }

            // The value is only ever written into the field. It is not kept or logged here.
            if (m.action == Action.FillContextTarget) {
                Port.postMessage({
                    action: Action.FillContextTargetResult,
                    insertResult: fillContextTarget(m.value)
                } as AddonMessage);
            }
        });
    }

    window.addEventListener("pageshow", () => {
        pageShowFired = true;
        clearTimeout(missingPageShowTimer);
        if (configReady) {
            startup();
        }
    });
    window.addEventListener("pagehide", () => {
        inputsObserver.disconnect();
        forgetContextTarget();
        observedShadowRoots = new WeakSet<ShadowRoot>();
        document.removeEventListener("click", onUserInteractionMaybeRevealingForm, true);
        document.removeEventListener("focusin", onUserInteractionMaybeRevealingForm, true);
        if (Port.raw) Port.postMessage({ action: Action.PageHide });
        // Null if startup hasn't finished yet or after an earlier pagehide (e.g. a bfcache page hidden again)
        formFilling?.setSignInOffer(false);
        formFilling?.removeKeeIconFromAllFields();
        Port.shutdown();
        connected = false;
        formUtils = undefined;
        formSaving = undefined;
        formFilling = undefined;
    });


    (async () => {
        await configManager.load();
        configReady = true;
        if (pageShowFired) {
            startup();
        } else {
            // Page show does not always fire (e.g. on first install of the extension)
            // so we won't wait around forever, at the cost of occasional duplicate
            // startup code - broadly limited to discovering that the message port
            // is already established.
            missingPageShowTimer = window.setTimeout(startup, 1500);
        }
    })();

}
