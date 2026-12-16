import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { STAGED_EXTENSION_DIR } from "./paths";

// A test cannot choose an item of the browser's context menu or press a keyboard shortcut, so it
// could never reach what Kee does when the user does. This adds a few lines to the START OF THE
// STAGED COPY of the background (never to the build in ./extension, and never to the source). They
// keep the listeners that Kee registers for chrome.contextMenus.onClicked and
// chrome.commands.onCommand, and record what happens to chrome.action.openPopup, so that a test can
// call the real listeners the way the browser would and see whether the popup opened.
// They also record the context menu items Kee creates (the current set, reset by removeAll) and the
// arguments of chrome.windows.create (the floating popup).
// The hooks live on globalThis.__e2eHooks of the service worker.
//
// "Firefox-like windows" (hooks.firefoxLikeWindows, off by default; a test turns it on through
// session.setFirefoxLikeWindows). Chromium and Firefox differ in how a new window's tab looks to the
// background while the window is being created, and Kee's handling of that differs (main.ts
// recognises the floating popup's tab by URL because windows.onFocusChanged and tabs.onActivated
// fire BEFORE chrome.windows.create() resolves, so Kee does not yet know the window id):
//   - Chromium reports the tab's url as "" and its pendingUrl as the popup page, so the URL check works.
//   - Firefox reports a loading tab's url as "about:blank" and has no pendingUrl at all.
// When the toggle is on, this simulates the Firefox behaviour in Chromium:
//   - chrome.windows.create resolves to Kee only 500 ms after the browser has really created the
//     window, so the browser's focus and activation events for the new window reach Kee's listeners
//     first (as in Firefox), and during that time the window id is "masked";
//   - chrome.tabs.get and chrome.tabs.query report tabs of a masked window with url "about:blank" and
//     no pendingUrl (copies; the browser's own objects are not touched). The tabs in the result of
//     windows.create are masked the same way.
// Kee calls these methods at call time on the chrome.* objects (it never keeps a reference taken at
// start-up), so replacing the methods here is seen by all of its code.
const HOOKS = `
globalThis.__e2eHooks = { clicked: [], command: [], openPopup: [], notifications: [], menu: [], windowsCreate: [], firefoxLikeWindows: false };
{
  const hooks = globalThis.__e2eHooks;
  const keep = (event, list) => {
    const add = event.addListener.bind(event);
    event.addListener = listener => { list.push(listener); return add(listener); };
  };
  keep(chrome.contextMenus.onClicked, hooks.clicked);
  keep(chrome.commands.onCommand, hooks.command);
  const open = chrome.action.openPopup && chrome.action.openPopup.bind(chrome.action);
  chrome.action.openPopup = (...args) => {
    hooks.openPopup.push("called");
    let result;
    try { result = open(...args); } catch (e) { hooks.openPopup.push("threw: " + e); throw e; }
    Promise.resolve(result).then(
      () => hooks.openPopup.push("resolved"),
      e => hooks.openPopup.push("rejected: " + e)
    );
    return result;
  };
  const createItem = chrome.contextMenus.create.bind(chrome.contextMenus);
  chrome.contextMenus.create = (props, ...rest) => {
    hooks.menu.push({ id: props.id, title: props.title ?? null, type: props.type ?? "normal" });
    return createItem(props, ...rest);
  };
  const removeAllItems = chrome.contextMenus.removeAll.bind(chrome.contextMenus);
  chrome.contextMenus.removeAll = (...args) => { hooks.menu.length = 0; return removeAllItems(...args); };
  const createWindow = chrome.windows.create.bind(chrome.windows);
  const masked = new Set();
  const maskTab = tab => {
    if (!tab || !masked.has(tab.windowId)) return tab;
    const copy = { ...tab, url: "about:blank" };
    delete copy.pendingUrl;
    return copy;
  };
  const maskWindow = w => (w && w.tabs ? { ...w, tabs: w.tabs.map(maskTab) } : w);
  chrome.windows.create = (...args) => {
    hooks.windowsCreate.push(JSON.parse(JSON.stringify(args[0] ?? null)));
    if (!hooks.firefoxLikeWindows || typeof args[args.length - 1] === "function") return createWindow(...args);
    return createWindow(...args).then(async w => {
      masked.add(w.id);
      await new Promise(resolve => setTimeout(resolve, 500));
      const result = maskWindow(w);
      masked.delete(w.id);
      return result;
    });
  };
  // Both methods are promise-based in Kee; a callback is passed through unchanged
  const getTab = chrome.tabs.get.bind(chrome.tabs);
  chrome.tabs.get = (...args) => {
    if (typeof args[args.length - 1] === "function") return getTab(...args);
    return getTab(...args).then(maskTab);
  };
  const queryTabs = chrome.tabs.query.bind(chrome.tabs);
  chrome.tabs.query = (...args) => {
    if (typeof args[args.length - 1] === "function") return queryTabs(...args);
    return queryTabs(...args).then(tabs => tabs.map(maskTab));
  };
  const notify = chrome.notifications.create.bind(chrome.notifications);
  chrome.notifications.create = (...args) => { hooks.notifications.push(JSON.stringify(args[0])); return notify(...args); };
}
`;

// Adds the hooks to the staged background. Idempotent.
export function addMenuHooksToStagedBuild(): void {
    const file = join(STAGED_EXTENSION_DIR, "dist", "background", "index.js");
    const source = readFileSync(file, "utf8");
    if (source.includes("__e2eHooks")) return;
    writeFileSync(file, HOOKS + source);
}
