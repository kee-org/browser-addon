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
    entries: { title: string; uuid?: string }[];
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
        frame.entries.forEach((entry, j) => {
            safeCreate({
                id: matchedLoginMenuId(frame.frameId, j),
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
