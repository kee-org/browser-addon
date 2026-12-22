import type { AddonMessage } from "../common/AddonMessage";
import { KeeLog } from "../common/Logger";
import { KeeNotification } from "../common/KeeNotification";
import { Action } from "../common/Action";
import { SITE_RULES_PROFILE } from "../common/passwordRulesProfile";
import { configManager } from "../common/ConfigManager";
import type { VaultMessage } from "../common/VaultMessage";
import { VaultAction } from "../common/VaultAction";
import { Entry } from "../common/model/Entry";
import { isHiddenByExpiry } from "../common/expiry";
import { iconForSave } from "../common/saveIcon";
import { kee } from "./KF";
import { commandManager } from "./commands";
import { withoutPasskeyOnly } from "./passkeyOnlyEntries";
import { getPasskeyManager, removePasskeyForPopup } from "./passkeys/passkeyDeps";
import { withoutPasskeySummaries } from "./passkeySummaries";
import { fieldHints } from "./fieldHints";
import { accountManager } from "./AccountManager";
import { rememberMruGroup } from "./mruGroup";
import { findChangePasswordUrl } from "./changePassword";
import { contextTargets } from "./contextTarget";
import { generatorLaunches } from "./generatorLaunch";
import { passwordRulesAttribute } from "../common/passwordRules";
import { ContextInserter, isKeeExtensionSender } from "./contextInsert";
import { sanitiseAnchor } from "./floatingPopup";
import { checkFillTarget } from "./popupTarget";
import { classifySubmission, shouldWithdrawPending, updateTargetOf } from "./submittedDataClassifier";
import { entryKey, hintForEntries, signInFlow } from "./signInFlow";
import type { SubmitStepInfo } from "../common/signInFlowTypes";
import type { SubmittedData } from "../common/SubmittedData";
import {
    passwordOf,
    usernameOf,
    withCarriedUsername,
    withSubmittedSteps
} from "../common/submittedLogin";


// Generates from the site's rules. If that is not possible, the default (first) profile is used
// instead and the site-rules entry is withdrawn, so the generator falls back to a normal profile.
// Returns the password, or null when there is no profile to fall back to. Never logs the password.
async function generateForSiteRules(tabUrl: string, pageRulesText: string | undefined): Promise<string | null> {
    try {
        const password = await kee.generatePasswordFromSiteRules(tabUrl, pageRulesText);
        if (password) return password;
    } catch (e) {
        KeeLog.warn("Could not generate a password from this site's rules, using the default profile: " + e);
    }
    kee.store.updateSiteRules(null);
    const fallback = kee.store.state.PasswordProfiles[0]?.name;
    return fallback ? kee.generatePassword(fallback, tabUrl) : null;
}

// Puts a generated password into the field recorded by the last right-click or command (see
// contextTarget.ts). The page frame answers through pageMessageHandler.
const contextInserter = new ContextInserter(contextTargets, (tabId, frameId) =>
    kee.tabStates.get(tabId)?.framePorts.get(frameId)
);

// Sign-in flow bookkeeping. Callers check configManager.current.rememberSignInFlow first. The frame's
// URL comes from the browser, never from the message. No helper logs a username or a field value.

// Records a fill only when the page is filling an entry this frame was offered in its last answer.
function recordEntryFilled(port: chrome.runtime.Port, filled: NonNullable<AddonMessage["entryFilled"]>) {
    const tabId = port.sender.tab.id;
    const frame = kee.tabStates.get(tabId)?.frames.get(port.sender.frameId);
    if (!frame?.offeredEntryKeys.has(entryKey(filled.uuid, filled.dbFileName))) {
        KeeLog.debug("Ignored a fill of an entry that was not offered to this frame");
        return;
    }
    signInFlow.entryFilled(
        tabId,
        port.sender.url,
        { uuid: filled.uuid, dbFileName: filled.dbFileName },
        filled.manual ? "chosen" : "filled"
    );
}

// Runs before any await in the submit handler, so the step is recorded even if the save offer waits.
// A username counts only when the submit was trusted. An untrusted submit is still offered for save.
function recordSubmittedStep(
    port: chrome.runtime.Port,
    submitted: SubmittedData,
    submitStep: SubmitStepInfo
) {
    const value = usernameOf(submitted.fields);
    const username =
        value && value.trim().length > 0 && submitStep.trusted
            ? {
                  value,
                  origin: submitStep.usernameOrigin ?? ("typed" as const),
                  locator: submitStep.usernameLocator
              }
            : undefined;
    signInFlow.stepSubmitted(
        port.sender.tab.id,
        port.sender.url,
        {
            url: submitted.url,
            formSignature: submitStep.formSignature,
            roles: submitStep.roles,
            filledEntry: submitStep.filledEntry,
            autoSubmitted: submitStep.autoSubmitted
        },
        username
    );
}

// The page submitted what Kee filled. A password role completes the sign-in.
function recordFilledLoginStep(
    port: chrome.runtime.Port,
    filled: { url: string; username?: string },
    submitStep: SubmitStepInfo
) {
    const tabId = port.sender.tab.id;
    const value = filled.username;
    const username =
        value && value.trim().length > 0 && (submitStep.trusted || submitStep.autoSubmitted)
            ? { value, origin: "filled" as const }
            : undefined;
    signInFlow.stepSubmitted(
        tabId,
        port.sender.url,
        {
            url: filled.url,
            formSignature: submitStep.formSignature,
            roles: submitStep.roles,
            filledEntry: submitStep.filledEntry,
            autoSubmitted: submitStep.autoSubmitted
        },
        username
    );
    if (submitStep.roles.includes("password")) signInFlow.completed(tabId);
}

// Asks every frame of the tab to run form detection again. A dead port is skipped.
function postDetectFormsToTab(tabId: number) {
    kee.tabStates.get(tabId)?.framePorts.forEach(port => {
        try {
            port.postMessage({
                action: Action.DetectForms
            });
        } catch (e) {
            KeeLog.debug("Skipped a frame port that is no longer connected");
        }
    });
}

// callbacks for messaging / ports

export async function browserPopupMessageHandler(this: chrome.runtime.Port, msg: AddonMessage) {
    if (msg.mutation) {
        kee.store.onRemoteMessage(this, msg.mutation);
    }

    if (KeeLog && KeeLog.debug) {
        KeeLog.debug("In background script, received message from browser popup script.");
    }

    if (msg.removeNotification) {
        kee.removeUserNotifications((n: KeeNotification) => n.id != msg.removeNotification);
    }
    if (msg.loadUrlUpgradeKee) {
        chrome.tabs.create({
            url: "https://www.kee.pm/upgrade-kprpc"
        });
    }
    const popupTabId = kee.popupTargetTabId(this);
    if (msg.action == Action.GetPasswordProfiles) {
        const passwordProfiles = await kee.getPasswordProfiles();
        kee.store.updatePasswordProfiles(passwordProfiles);
        kee.store.updateSiteRules(
            await kee.siteRulesForGenerator(
                kee.tabStates.get(popupTabId)?.url,
                passwordRulesAttribute(msg.passwordRules)
            )
        );
    }
    if (msg.action === Action.GeneratePassword) {
        const generatedPassword =
            msg.passwordProfile === SITE_RULES_PROFILE
                ? await generateForSiteRules(
                      kee.tabStates.get(popupTabId)?.url,
                      passwordRulesAttribute(msg.passwordRules)
                  )
                : await kee.generatePassword(
                      msg.passwordProfile,
                      msg.url ?? kee.tabStates.get(popupTabId)?.url ?? "unknown URL"
                  );
        if (generatedPassword) {
            kee.store.updateGeneratedPassword(generatedPassword);
        } else {
            KeeLog.warn(
                "Kee received an empty/missing password. Check the configuration of your password manager."
            );
        }
    }
    if (msg.action === Action.InsertGeneratedPassword) {
        // Only Kee's own extension pages may ask for an insert. The password is passed on, never logged.
        if (!isKeeExtensionSender(this.sender?.url, chrome.runtime.getURL(""))) return;
        const insertResult = await contextInserter.insert(popupTabId, msg.generatedPassword);
        try {
            this.postMessage({ insertResult } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Popup closed before the insert finished");
        }
        // The password is now in use, so its backup is stored. A failure here must not affect the reply above.
        if (insertResult === "filled") {
            await kee.backupGeneratedPassword(msg.generatedPassword);
        }
    }
    if (msg.action === Action.BackupGeneratedPassword) {
        // Only Kee's own extension pages may ask for a backup. The password is passed on, never logged.
        if (!isKeeExtensionSender(this.sender?.url, chrome.runtime.getURL(""))) return;
        await kee.backupGeneratedPassword(msg.generatedPassword);
    }
    if (msg.action === Action.CreateEntry || msg.action === Action.UpdateEntry) {
        if (kee.store.state.connected) {
            const sourceEntry = kee.store.state.saveState.newEntry;
            const existingOrTemporaryUuid = sourceEntry.uuid;
            const dbFileName = sourceEntry.database.fileName;
            const parentGroupUuid: string = sourceEntry.parentGroup.uuid;

            // The favicon is only known when the popup mounts, so it is attached here rather than
            // when the entry is opened for editing. iconForSave decides whether it replaces the icon.
            const icon = iconForSave({
                isUpdate: msg.action === Action.UpdateEntry,
                saveFavicons: configManager.current.saveFavicons,
                favicon: kee.store.state.saveState.favicon,
                faviconPageUrl: kee.store.state.saveState.faviconPageUrl,
                entry: sourceEntry
            });
            // The favicon is used once per save, so clear it from the authoritative store.
            kee.store.updateSaveState({
                ...kee.store.state.saveState,
                favicon: null,
                faviconPageUrl: null
            });

            // shallow clone so we don't impact the values we have to wipe out below
            // KPRPC has particular expectations about some Entry properties.
            // parent group UUID, DB and UUID should all be undefined or null as set below.
            const entry = new Entry(
                Object.assign(Object.assign({} as Entry, sourceEntry) as Entry, {
                    parentGroup: undefined,
                    uuid: null,
                    database: undefined,
                    icon
                })
            );

            // Might be changed by the user before KPRPC says all worked OK
            const tabId = popupTabId;
            const clearSubmittedData = () => {
                if (kee.persistentTabStates.get(tabId)?.items?.length > 0) {
                    kee.persistentTabStates.get(
                        tabId
                    ).items = kee.persistentTabStates
                        .get(tabId)
                        .items.filter(item => item.itemType !== "submittedData");
                }
            };

            if (msg.action === Action.UpdateEntry) {
                kee.store.updateEntryUpdateStartedAtTimestamp(Date.now());
                kee.updateLogin(
                    entry,
                    existingOrTemporaryUuid,
                    dbFileName,
                    clearSubmittedData
                );
            } else {
                kee.addLogin(entry, parentGroupUuid, dbFileName, clearSubmittedData);
                // Only new entries change the preferred group; an update reuses the entry's own group.
                rememberMruGroup(configManager.current, dbFileName, parentGroupUuid);
                configManager.save();
            }
        }
    }

    if (msg.action == Action.ManualFill && msg.selectedEntryIndex != null) {
        const given = kee.popupPorts.get(this)?.given;
        const check = checkFillTarget(
            given,
            msg.frameId,
            given ? kee.tabStates.get(given.tabId)?.framePorts.get(given.frameId) : undefined
        );
        if (check.ok === true) {
            try {
                kee.tabStates.get(given.tabId).framePorts.get(given.frameId).postMessage(msg);
            } catch (e) {
                KeeLog.info("Not filling: the page could not be reached");
            }
        } else {
            KeeLog.info("Not filling: " + check.reason);
        }
    }

    if (msg.action === Action.OpenKeePass) {
        kee.openKeePass();
    }
    if (msg.action === Action.OpenKeeVault) {
        await kee.openKeeVault();
    }
    if (msg.action === Action.FindChangePasswordUrl && msg.url) {
        const changePasswordResult = await findChangePasswordUrl(msg.url);
        try {
            kee.browserPopupPort.postMessage({ changePasswordResult } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Popup closed before the change-password lookup finished");
        }
    }
    if (msg.findMatches) {
        const result = await kee.findLogins(
            null,
            null,
            msg.findMatches.uuid,
            msg.findMatches.DBfilename,
            null,
            null
        );
        kee.browserPopupPort.postMessage({
            findMatchesResult: result
        } as AddonMessage);
    }
    if (msg.loginEditor) {
        kee.launchLoginEditor(msg.loginEditor.uuid, msg.loginEditor.DBfilename);
    }
    if (msg.action === Action.DetectForms) {
        postDetectFormsToTab(popupTabId);
    }
    if (msg.action === Action.ForgetSignInFlow) {
        signInFlow.forget(popupTabId);
        postDetectFormsToTab(popupTabId);
    }
    // Only the toolbar popup can remove a passkey (F5). Other ports never reach this code. The answer goes
    // back on this port only.
    // The popup asks once when it opens for the notice of the last automatic upgrade (F4). It is handed out once.
    if (msg.action === Action.TakePasskeyUpgradeNotice) {
        const passkeyUpgradeNotice = await getPasskeyManager().takeUpgradeNotice();
        try {
            this.postMessage({ passkeyUpgradeNotice } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Popup closed before the upgrade notice was sent");
        }
    }
    if (msg.action === Action.RemovePasskey) {
        const removePasskeyResult = await removePasskeyForPopup(msg.removePasskey);
        try {
            this.postMessage({ action: Action.RemovePasskeyResult, removePasskeyResult } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Popup closed before the passkey removal finished");
        }
    }
}

export async function pageMessageHandler(this: chrome.runtime.Port, msg: AddonMessage) {
    if (KeeLog && KeeLog.debug) {
        KeeLog.debug(
            `In background script, received message from page script (tab ${this.sender?.tab?.id}, ` +
                `frame ${this.sender?.frameId}): ${msg.action ?? Object.keys(msg).join(", ")}`
        );
    }

    if (msg.action === Action.FillContextTargetResult) {
        contextInserter.replyReceived(msg.insertResult);
        return;
    }

    if (msg.action === Action.QueryGeneratorTargetResult) {
        generatorLaunches.answerReceived(this.sender.tab.id, this.sender.frameId, msg.generatorTarget);
        return;
    }

    if (msg.mutation) {
        kee.store.onRemoteMessage(this, msg.mutation);
    }

    if (msg.fieldHints) {
        const uri = msg.fieldHints.uri;
        const names = await fieldHints.hintsFor(uri);
        try {
            this.postMessage({ fieldHintsResult: { uri, names } } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Page port closed before the field hints could be delivered");
        }
    }

    if (msg.entryFilled && configManager.current.rememberSignInFlow) {
        recordEntryFilled(this, msg.entryFilled);
    }

    if (msg.findMatches) {
        kee.tabStates.get(this.sender.tab.id).frames.get(this.sender.frameId).entries = [];
        // The context menu may be listing entries from this frame's previous page
        if (this.sender.tab.id === kee.foregroundTabId) commandManager.setupContextMenuItems();
        const result = await kee.findLogins(
            msg.findMatches.uri,
            null,
            null,
            null,
            null,
            null
        );
        // Expired entries are left out in "hide" mode, and passkey-only entries (no password to fill)
        // are always left out. This one list feeds auto-fill, the sign-in flow's offers and the popup's
        // matched list, so they agree. Lookups for a specific entry (the popup's details) are not filtered.
        const visible = result
            ? withoutPasskeyOnly(result).filter(
                  e => !isHiddenByExpiry(e, configManager.current.expiredEntriesMode, Date.now())
              )
            : result;
        // The page never gets passkey summaries (their credential ids are for the popup only).
        const forPage = visible ? withoutPasskeySummaries(visible) : visible;
        // The offered set is replaced on every answer, so a fill can only use this answer's entries.
        const offeredFrame = kee.tabStates.get(this.sender.tab.id)?.frames.get(this.sender.frameId);
        if (offeredFrame) {
            offeredFrame.offeredEntryKeys = new Set(
                (visible ?? []).map(e => entryKey(e.uuid, e.database?.fileName))
            );
        }
        // Computed after the search so that steps submitted while it ran are included.
        const flowHint = configManager.current.rememberSignInFlow
            ? hintForEntries(
                  signInFlow.hintFor(this.sender.tab.id, this.sender.url),
                  visible
              )
            : undefined;
        // The page may have navigated away (closing its port) while we waited for the search
        try {
            this.postMessage({
                isForegroundTab: this.sender.tab.id === kee.foregroundTabId,
                findMatchesResult: forPage,
                flowHint
            } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Page port closed before the search result could be delivered");
        }

        // This frame's entries were cleared above. If the page matches any of them to a form it
        // reports them (msg.entries below), usually before the scheduled update runs.
        if (this.sender.tab.id === kee.foregroundTabId) kee.scheduleBrowserActionUpdate();
    }
    if (msg.removeNotification) {
        kee.removeUserNotifications((n: KeeNotification) => n.id != msg.removeNotification);
        try {
            kee.browserPopupPort.postMessage({
                isForegroundTab: this.sender.tab.id === kee.foregroundTabId
            } as AddonMessage);
        } catch (e) {
            /* whatever */
        }
    }
    if (msg.entries) {
        // Sent by the page after matching, when its most relevant form has matching entries.
        // Read by frameIdWithMatchedLogins when the popup opens and for the toolbar badge.
        // Passkey-only entries are never offered to the page's matched list, field icon or badge.
        kee.tabStates.get(this.sender.tab.id).frames.get(this.sender.frameId).entries =
            withoutPasskeyOnly(msg.entries);
        // The context menu lists these, and was probably built before they were known
        if (this.sender.tab.id === kee.foregroundTabId) {
            commandManager.setupContextMenuItems();
            kee.scheduleBrowserActionUpdate();
        }
    }
    if (msg.filledLoginSubmitted) {
        const rememberFlow = configManager.current.rememberSignInFlow;
        if (msg.submitStep && rememberFlow) {
            recordFilledLoginStep(this, msg.filledLoginSubmitted, msg.submitStep);
        }
        // A filled submit may not carry the username itself (a password-only step), so the username
        // from the sign-in flow is used when there is one.
        const filled = rememberFlow && !msg.filledLoginSubmitted.username
            ? {
                  ...msg.filledLoginSubmitted,
                  username: signInFlow.usernameFor(this.sender.tab.id, this.sender.url)?.value
              }
            : msg.filledLoginSubmitted;
        // The user submitted the credentials Kee filled in. If that completes a pending offer for the
        // same site and username (an earlier mistyped attempt), the stale offer is withdrawn.
        const state = kee.persistentTabStates.get(this.sender.tab.id);
        if (state) {
            state.items = state.items.filter(
                item =>
                    item.itemType !== "submittedData" ||
                    !shouldWithdrawPending(item.submittedData, filled)
            );
            kee.configureBrowserActionIcon();
        }
    }
    if (msg.submittedData) {
        const tabId = this.sender.tab.id;
        const rememberFlow = configManager.current.rememberSignInFlow;
        if (msg.submitStep && rememberFlow) {
            recordSubmittedStep(this, msg.submittedData, msg.submitStep);
        }
        // A password submitted without a username takes the username from an earlier step of the
        // same sign-in. The incoming message object is not changed.
        const carried = rememberFlow ? signInFlow.usernameFor(tabId, this.sender.url) : undefined;
        const merged =
            !!carried &&
            !usernameOf(msg.submittedData.fields) &&
            !!passwordOf(msg.submittedData.fields);
        // The steps of a merged submit come from the flow: the carried username keeps its step and the
        // password fields take the step just recorded. The steps are stored whatever the setting is.
        const submitted = merged
            ? withSubmittedSteps(
                  withCarriedUsername(msg.submittedData, carried),
                  carried.step,
                  signInFlow.flowFor(tabId)?.stepCount ?? 0
              )
            : msg.submittedData;

        const classification = await classifySubmission({
            submitted,
            databaseIsOpen:
                kee.store.state.KeePassDatabases.length > 0 && kee.store.state.connected,
            findLogins: url => kee.findLogins(url, null, null, null, null, null)
        });
        // Masked passwords are never offered.
        if (classification.kind === "ignore") return;
        // Credentials that already exist need no offer, and they supersede an earlier one.
        if (classification.kind === "known") {
            if (merged) signInFlow.completed(tabId);
            const state = kee.persistentTabStates.get(tabId);
            if (state) {
                state.items = state.items.filter(item => item.itemType !== "submittedData");
            }
            kee.configureBrowserActionIcon();
            return;
        }

        // A changed password for a known account offers to update that entry. The copy keeps the
        // incoming message object unchanged.
        const submittedData =
            classification.kind === "passwordChanged"
                ? { ...submitted, updateTarget: updateTargetOf(classification.target) }
                : submitted;

        // A username-only step of a sign-in in progress is offered quietly. The popup still lists it,
        // but it raises no notification and does not light the badge. A password submit replaces it.
        const quiet = rememberFlow && !passwordOf(submitted.fields) && !!signInFlow.flowFor(tabId);

        const persistentItem = {
            itemType: "submittedData" as const,
            submittedData,
            creationDate: new Date(),
            ...(quiet && { quiet: true })
        };

        if (!kee.persistentTabStates.get(this.sender.tab.id)) {
            kee.persistentTabStates.set(this.sender.tab.id, {
                items: []
            });
        }

        // Don't allow more than one entry to be tracked for this tab
        if (kee.persistentTabStates.get(this.sender.tab.id)) {
            kee.persistentTabStates.get(
                this.sender.tab.id
            ).items = kee.persistentTabStates
                .get(this.sender.tab.id)
                .items.filter(item => item.itemType !== "submittedData");
        }

        kee.persistentTabStates.get(this.sender.tab.id).items.push(persistentItem);

        // Don't alert the user if it's less than 90 seconds since they initiated an
        // update request - highly likely that this is just the result of that
        // operation being submitted to the website.
        if (kee.store.state.entryUpdateStartedAtTimestamp >= Date.now() - 90000) return;

        if (!quiet && configManager.current.notificationCountSavePassword < 10) {
            chrome.notifications.create({
                type: "basic",
                iconUrl: chrome.runtime.getURL("/assets/images/128.png"),
                title: $STR("savePasswordText"),
                message:
                    $STR("notification_save_password_tip") +
                    "\n" +
                    $STR("notification_only_shown_some_times")
            });
            configManager.setASAP({
                notificationCountSavePassword:
                    configManager.current.notificationCountSavePassword + 1
            });
        }
        kee.configureBrowserActionIcon();
    }
    if (msg.action === Action.ShowMatchesInPopup) {
        const tabId = this.sender.tab.id;
        const frameId = this.sender.frameId;
        // A click on the icon of a webauthn field goes to a listening conditional passkey request in this tab, if it has
        // candidates (F3). Every other click, and a page that lies about the field, gets at most the passkey consent it
        // could get from a real webauthn field. Otherwise the matches popup opens as before.
        const framePasswordMatches = (kee.tabStates.get(tabId)?.frames.get(frameId)?.entries?.length ?? 0) > 0;
        if (msg.webauthnField === true && getPasskeyManager().offeredIconClick(tabId, frameId, framePasswordMatches)) return;
        kee.showMatchesInPopup(tabId, frameId, sanitiseAnchor(msg.anchor));
        return;
    }
    if (msg.action === Action.PageHide) {
        // Diagnostics only, for PAGEHIDE_FRAME_PORTS_BUG.md: the lookup below uses the frame id as a tab id
        const senderTabPorts = kee.tabStates.get(this.sender?.tab?.id)?.framePorts;
        const registeredPort = senderTabPorts?.get(this.sender?.frameId);
        KeeLog.debug(
            `pageHide from tab ${this.sender?.tab?.id}, frame ${this.sender?.frameId}. ` +
                `Ports registered for that tab: ${senderTabPorts?.size ?? 0}. This frame's registered port: ` +
                (!registeredPort ? "none" : registeredPort === this ? "the sender" : "a different port") +
                `. A tab whose id equals the frame id exists: ${kee.tabStates.has(this.sender?.frameId)}`
        );
        try {
            kee.tabStates.get(this.sender.frameId).framePorts.forEach((port, key, map) => {
                try {
                    port.disconnect();
                } catch (e) {
                    if (KeeLog && KeeLog.debug) {
                        KeeLog.debug(
                            "failed to disconnect a frame port on tab " +
                                key +
                                ". This is probably not a problem but we may now be reliant on browser " +
                                "GC to clear down memory. The exception that caused this is: " +
                                e.message +
                                " : " +
                                e.stack
                        );
                    }
                } finally {
                    map.delete(key);
                }
            });
        } catch (e) {
            // Happens when an iframe is hidden after the top-level frame. The
            // only impact is some messaging ports remaining open for longer
            // than required. Pretty sure the browser has to deal with this
            // situation already - probably just through standard GC.
        }
        if (this.sender.frameId === 0) {
            kee.deleteTabState(this.sender.tab.id);
        }
    }
}

export function vaultMessageHandler(this: chrome.runtime.Port, msg: VaultMessage) {
    if (msg.mutation) {
        kee.store.onRemoteMessage(this, msg.mutation);
    }

    let result;
    if (KeeLog && KeeLog.debug) {
        KeeLog.debug("In background script, received message from vault script.");
    }
    switch (msg.action) {
        case VaultAction.Init:
            result = kee.KeePassRPC.startEventSession(
                msg.sessionId,
                msg.features,
                msgToPage => this.postMessage(msgToPage)
            );
            if (result) {
                this.postMessage(result);
            }
            return;
        case VaultAction.MessageToClient:
            result = kee.KeePassRPC.eventSessionMessageFromPage(msg);
            if (result) {
                this.postMessage(result);
            }
            return;
        case VaultAction.FocusRequired:
            chrome.tabs.update(this.sender.tab.id, { active: true });
            chrome.windows.update(this.sender.tab.windowId, { focused: true });
            return;
        case VaultAction.AccountChanged:
            accountManager.processNewTokens(msg.tokens);
            return;
    }
}
