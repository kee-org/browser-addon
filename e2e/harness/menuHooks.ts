import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { STAGED_EXTENSION_DIR } from "./paths";

// A test cannot choose an item of the browser's context menu or press a keyboard shortcut, so it
// could never reach what Kee does when the user does. This adds a few lines to the START OF THE
// STAGED COPY of the background (never to the build in ./extension, and never to the source). They
// keep the listeners that Kee registers for chrome.contextMenus.onClicked and
// chrome.commands.onCommand, and record what happens to chrome.action.openPopup, so that a test can
// call the real listeners the way the browser would and see whether the popup opened.
// The hooks live on globalThis.__e2eHooks of the service worker.
const HOOKS = `
globalThis.__e2eHooks = { clicked: [], command: [], openPopup: [], notifications: [] };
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
