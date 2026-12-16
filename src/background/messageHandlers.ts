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
        kee.tabStates.get(popupTabId)?.framePorts.forEach(port => {
            port.postMessage({
                action: Action.DetectForms
            });
        }, this);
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
        // Expired entries are left out in "hide" mode. This one list feeds auto-fill and the popup's
        // matched list, so they agree. Lookups for a specific entry
        // (the popup's details) are not filtered.
        const visible = result?.filter(
            e => !isHiddenByExpiry(e, configManager.current.expiredEntriesMode, Date.now())
        );
        // The page may have navigated away (closing its port) while we waited for the search
        try {
            this.postMessage({
                isForegroundTab: this.sender.tab.id === kee.foregroundTabId,
                findMatchesResult: visible
            } as AddonMessage);
        } catch (e) {
            KeeLog.debug("Page port closed before the search result could be delivered");
        }

        //TODO:f: content scripts are responsible for recording the results from the searches they initiated into the shared data store (and updating the set of results when the active tab is changed).
        // Maybe in future we can find a way to handle that in the background worker so we can immediately ask the browser action icon to update using the results.
        // Potential workaround if required is to force a "number of matched results" parameter in the call to this update function but yuk.
        //configureBrowserActionIcon();
        //TODO:f: would be nice to show number of matching results on browser action icon but either need another async call from the page (yuk) or to store the matched logins in the main store rather than passing them on the message object.
        //TODO:f: putting in main store will probably help with other new features too.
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
        //TODO:f: When/how is this msg sent? it might be somewhere we can trigger the browser action button update to display the number of matched items.
        kee.tabStates.get(this.sender.tab.id).frames.get(this.sender.frameId).entries =
            msg.entries;
        // The context menu lists these, and was probably built before they were known
        if (this.sender.tab.id === kee.foregroundTabId) commandManager.setupContextMenuItems();
    }
    if (msg.filledLoginSubmitted) {
        // The user submitted the credentials Kee filled in. If that completes a pending offer for the
        // same site and username (an earlier mistyped attempt), the stale offer is withdrawn.
        const state = kee.persistentTabStates.get(this.sender.tab.id);
        if (state) {
            state.items = state.items.filter(
                item =>
                    item.itemType !== "submittedData" ||
                    !shouldWithdrawPending(item.submittedData, msg.filledLoginSubmitted)
            );
            kee.configureBrowserActionIcon();
        }
    }
    if (msg.submittedData) {
        const classification = await classifySubmission({
            submitted: msg.submittedData,
            databaseIsOpen:
                kee.store.state.KeePassDatabases.length > 0 && kee.store.state.connected,
            findLogins: url => kee.findLogins(url, null, null, null, null, null)
        });
        // Masked passwords are never offered.
        if (classification.kind === "ignore") return;
        // Credentials that already exist need no offer, and they supersede an earlier one.
        if (classification.kind === "known") {
            const state = kee.persistentTabStates.get(this.sender.tab.id);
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
                ? { ...msg.submittedData, updateTarget: updateTargetOf(classification.target) }
                : msg.submittedData;

        const persistentItem = {
            itemType: "submittedData" as const,
            submittedData,
            creationDate: new Date()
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

        if (configManager.current.notificationCountSavePassword < 10) {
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
        kee.showMatchesInPopup(this.sender.tab.id, this.sender.frameId, sanitiseAnchor(msg.anchor));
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
