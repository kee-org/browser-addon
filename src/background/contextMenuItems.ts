// Pure helpers for the context menu: item ids and building the item list. Kee-free so it can be
// unit tested; commands.ts supplies the real state and the browser API.

import { KeeLog } from "../common/Logger";

const MATCHED_PREFIX = "matchedLogin-";

export function matchedLoginMenuId(frameId: number, entryIndex: number) {
    return `${MATCHED_PREFIX}${frameId}-${entryIndex}`;
}

export function parseMatchedLoginMenuId(id: string): { frameId: number; entryIndex: number } | null {
    const m = /^matchedLogin-(\d+)-(\d+)$/.exec(String(id));
    if (!m) return null;
    return { frameId: Number(m[1]), entryIndex: Number(m[2]) };
}

export interface MenuFrameSnapshot {
    frameId: number;
    // entryIndex is the entry's index in the page's own match list (Entry.entryIndex)
    entries: { title: string; uuid?: string; entryIndex?: number }[];
}

export interface MenuSnapshot {
    tabId: number;
    frames: MenuFrameSnapshot[];
    connected: boolean;
    databaseActive: boolean;
}

// Identifies what the matched entries part of the menu shows. Equal signatures mean no rebuild is needed.
export function menuSignature(tabId: number, frames: MenuFrameSnapshot[]) {
    const parts = frames
        .filter(f => f.entries && f.entries.length > 0)
        .sort((a, b) => a.frameId - b.frameId)
        .map(f => `${f.frameId}:${f.entries.map(e => `${e.uuid ?? ""}/${e.title}`).join(",")}`);
    return `${tabId}|${parts.join(";")}`;
}

export interface MenuBuildDeps {
    create: (properties: any) => void;
    removeAll: () => Promise<void>;
    // Firefox has an extra "password" context that Chrome rejects
    contexts: string[];
    detectFormsId: string;
    generatePasswordId: string;
    detectFormsTitle: string;
    generatePasswordTitle: string;
}

const URL_PATTERNS = ["http://*/*", "https://*/*"];

export async function buildContextMenu(snapshot: MenuSnapshot, deps: MenuBuildDeps) {
    await deps.removeAll();

    // A failure to create one item must not stop the others from being created.
    const safeCreate = (properties: any) => {
        try {
            deps.create(properties);
        } catch (e) {
            KeeLog.warn(`Failed to create context menu item ${properties.id}: ${e?.message}`);
        }
    };

    for (const frame of snapshot.frames) {
        frame.entries.forEach(entry => {
            // The page fills by the entry's index in its own match list (Entry.entryIndex), which is
            // not its position here: the page sorts the list it reports by relevance. The popup
            // sends the same index.
            const entryIndex = entry.entryIndex;
            if (typeof entryIndex !== "number" || !Number.isInteger(entryIndex) || entryIndex < 0) {
                KeeLog.warn("A matched entry has no index, so it is left out of the context menu");
                return;
            }
            safeCreate({
                id: matchedLoginMenuId(frame.frameId, entryIndex),
                title: entry.title,
                documentUrlPatterns: URL_PATTERNS,
                contexts: deps.contexts
            });
        });
    }

    safeCreate({ type: "separator", id: "separator1", documentUrlPatterns: URL_PATTERNS });

    if (snapshot.connected && snapshot.databaseActive) {
        safeCreate({
            id: deps.detectFormsId,
            title: deps.detectFormsTitle,
            documentUrlPatterns: URL_PATTERNS,
            contexts: deps.contexts
        });
    }

    if (snapshot.connected) {
        safeCreate({
            id: deps.generatePasswordId,
            title: deps.generatePasswordTitle,
            documentUrlPatterns: URL_PATTERNS,
            contexts: deps.contexts
        });
    }
}

// What the matched entries in the menu were built from: the tab, and the page port of each frame
// whose entries are listed. The menu can be out of date when it is shown (it is rebuilt a moment
// after a page reports its matches, and Chrome cannot refresh a menu that is already open), and an
// item names an index into one page's list, so it must never be applied to another page.
export interface BuiltMenu {
    tabId: number;
    pagePorts: Map<number, object>;
}

export type MenuFillCheck = { ok: true } | { ok: false; reason: string };

// currentPort is the port the clicked tab holds now for the item's frame.
export function checkMenuFillTarget(
    built: BuiltMenu | null,
    clickedTabId: number | undefined,
    frameId: number,
    currentPort: object | undefined
): MenuFillCheck {
    if (!built) return { ok: false, reason: "the menu has not been built" };
    if (clickedTabId === undefined || clickedTabId !== built.tabId) {
        return { ok: false, reason: "the menu was built for another tab" };
    }
    const builtPort = built.pagePorts.get(frameId);
    if (!builtPort) return { ok: false, reason: "the menu has no entries for that frame" };
    if (!currentPort || currentPort !== builtPort) {
        return { ok: false, reason: "the page changed after the menu was built" };
    }
    return { ok: true };
}
