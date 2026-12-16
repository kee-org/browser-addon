import { Command } from "./Command";
import { Action } from "../common/Action";
import { KeeLog } from "../common/Logger";
import { kee } from "./KF";
import { isFirefox } from "webext-detect";
import { createCoalescingRunner } from "./contextMenuScheduler";
import {
    type BuiltMenu,
    buildContextMenu,
    checkMenuFillTarget,
    menuSignature,
    parseMatchedLoginMenuId,
    type MenuSnapshot
} from "./contextMenuItems";


export class KFCommands {
    private builtSignature = "";
    private builtMenu: BuiltMenu | null = null;
    private menuRunner = createCoalescingRunner(() => this.rebuildContextMenu(), {
        onError: e => KeeLog.warn("Context menu rebuild failed: " + (e as Error)?.message)
    });

    public init() {
        chrome.commands.onCommand.addListener(command => {
            const store = kee.store;
            switch (command) {
                case Command.DetectForms:
                    if (store.state.connected && store.state.ActiveKeePassDatabaseIndex >= 0) {
                        kee.tabStates.get(kee.foregroundTabId)?.framePorts.forEach(port => {
                            try {
                                port.postMessage({ action: Action.DetectForms });
                            } catch (e) {
                                KeeLog.debug("Frame port closed before DetectForms could be sent");
                            }
                        });
                    }
                    break;
                case Command.PrimaryAction:
                    if (store.state.ActiveKeePassDatabaseIndex < 0) {
                        kee.loginToPasswordManager();
                    } else {
                        kee.tabStates.get(kee.foregroundTabId)?.framePorts.forEach(port => {
                            try {
                                port.postMessage({ action: Action.Primary });
                            } catch (e) {
                                KeeLog.debug("Frame port closed before the primary action could be sent");
                            }
                        });
                    }
                    break;
                case Command.GeneratePassword:
                    // The focused field of the top frame is the insert target, if it can take one.
                    kee.initiatePasswordGeneration("command", {
                        tabId: kee.foregroundTabId,
                        frameId: 0
                    });
                    break;
            }
        });

        this.initMenuShownRefresh();

        chrome.contextMenus.onClicked.addListener((info, tab) => {
            const id = info.menuItemId as string;
            const store = kee.store;
            switch (id) {
                case Command.DetectForms:
                    if (store.state.connected && store.state.ActiveKeePassDatabaseIndex >= 0) {
                        kee.tabStates.get(tab?.id ?? kee.foregroundTabId)?.framePorts.forEach(port => {
                            try {
                                port.postMessage({ action: Action.DetectForms });
                            } catch (e) {
                                KeeLog.debug("Frame port closed before DetectForms could be sent");
                            }
                        });
                    }
                    break;
                case Command.GeneratePassword:
                    // An editable field that was right-clicked is the insert target. The frame is
                    // the one the browser reports for the click, never anything from the page.
                    if (info.editable && tab?.id !== undefined && info.frameId !== undefined) {
                        kee.initiatePasswordGeneration("contextMenu", {
                            tabId: tab.id,
                            frameId: info.frameId
                        });
                    } else {
                        kee.initiatePasswordGeneration(undefined, undefined, tab?.id);
                    }
                    break;
            }
            const matched = parseMatchedLoginMenuId(id);
            if (matched) {
                const port = tab?.id === undefined ? undefined : kee.tabStates.get(tab.id)?.framePorts.get(matched.frameId);
                const check = checkMenuFillTarget(this.builtMenu, tab?.id, matched.frameId, port);
                if (check.ok === false) {
                    KeeLog.info("Not filling from the context menu: " + check.reason);
                    return;
                }
                try {
                    port.postMessage({
                        action: Action.ManualFill,
                        selectedEntryIndex: matched.entryIndex
                    });
                } catch (e) {
                    KeeLog.debug("Frame port closed before the chosen entry could be filled");
                }
            }
        });
    }

    // Public entry point. Requests are debounced and coalesced (see contextMenuScheduler.ts) so none
    // is lost when one arrives during a rebuild.
    public setupContextMenuItems() {
        this.menuRunner.request();
    }

    private currentSnapshot(): MenuSnapshot {
        const tabId = kee.foregroundTabId;
        const frames: MenuSnapshot["frames"] = [];
        if (tabId >= 0) {
            kee.tabStates.get(tabId)?.frames?.forEach((frame, frameId) => {
                if (frame?.entries?.length > 0) frames.push({ frameId, entries: frame.entries });
            });
        }
        return {
            tabId,
            frames,
            connected: kee.store.state.connected,
            databaseActive: kee.store.state.ActiveKeePassDatabaseIndex >= 0
        };
    }

    private async rebuildContextMenu() {
        const snapshot = this.currentSnapshot();
        this.builtSignature = menuSignature(snapshot.tabId, snapshot.frames);
        const pagePorts = new Map<number, object>();
        for (const frame of snapshot.frames) {
            const port = kee.tabStates.get(snapshot.tabId)?.framePorts.get(frame.frameId);
            if (port) pagePorts.set(frame.frameId, port);
        }
        this.builtMenu = { tabId: snapshot.tabId, pagePorts };
        await buildContextMenu(snapshot, {
            create: properties => {
                // Chrome reports problems through lastError rather than by throwing
                chrome.contextMenus.create(properties, () => {
                    if (chrome.runtime.lastError) {
                        KeeLog.warn(
                            `Context menu item ${properties.id} not created: ${chrome.runtime.lastError.message}`
                        );
                    }
                });
            },
            removeAll: () => chrome.contextMenus.removeAll(),
            contexts: isFirefox()
                ? ["editable", "frame", "image", "link", "page", "password", "selection"]
                : ["editable", "frame", "image", "link", "page", "selection"],
            detectFormsId: Command.DetectForms,
            generatePasswordId: Command.GeneratePassword,
            detectFormsTitle: $STR("Menu_Button_fillCurrentDocument_label"),
            generatePasswordTitle: $STR("Menu_Button_copyNewPasswordToClipboard_label")
        });
    }

    private initMenuShownRefresh() {
        // Only Firefox exposes onShown / refresh (chrome.menus is the native namespace there)
        const menus = (chrome as any).menus ?? chrome.contextMenus;
        if (!menus?.onShown?.addListener || typeof menus.refresh !== "function") return;
        menus.onShown.addListener(async (_info, tab) => {
            try {
                // The menu is built for the foreground tab; one shown for another tab (rare) is
                // left alone rather than rebuilt for a tab the user is not looking at
                if (tab?.id !== undefined && tab.id !== kee.foregroundTabId) return;
                const snapshot = this.currentSnapshot();
                if (menuSignature(snapshot.tabId, snapshot.frames) === this.builtSignature) return;
                await this.menuRunner.runNow();
                await menus.refresh();
            } catch (e) {
                KeeLog.debug("Unable to refresh the context menu while it was shown: " + e?.message);
            }
        });
    }
}

// initialise the command system
export const commandManager = new KFCommands();
commandManager.init();
