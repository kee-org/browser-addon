import { FloatingPopupManager } from "./floatingPopup";
import { KeeLog } from "../common/Logger";

// The one floating popup manager, wired to the real browser APIs. Kept apart from floatingPopup.ts
// so that module has no global dependencies.
export const floatingPopup = new FloatingPopupManager({
    windows: chrome.windows as any,
    tabs: chrome.tabs as any,
    popupUrl: chrome.runtime.getURL("/dist/popup/index.html"),
    windowIdNone: chrome.windows.WINDOW_ID_NONE,
    log: message => KeeLog.debug(message)
});
