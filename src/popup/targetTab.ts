// The tab the popup acts on. In the toolbar popup that is the active tab of the current window, but
// in the floating popup (a window of its own, see background/floatingPopup.ts) the active tab of the
// current window is the popup itself. So the background says which tab the popup is for when the
// popup connects, and everything in the popup uses these helpers rather than querying for it.

let targetTabId: number | undefined;

export function setTargetTabId(tabId: number | undefined) {
    targetTabId = typeof tabId === "number" && tabId >= 0 ? tabId : undefined;
}

export function getTargetTabId(): number | undefined {
    return targetTabId;
}

// The target tab, or the active tab of the current window when the background did not say or the
// tab has gone.
export async function getTargetTab(): Promise<chrome.tabs.Tab | undefined> {
    if (targetTabId !== undefined) {
        try {
            const tab = await chrome.tabs.get(targetTabId);
            if (tab) return tab;
        } catch {
            // Fall through to the query
        }
    }
    return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}

export interface WindowRef {
    id?: number;
    type?: string;
}

// Which existing normal browser window should get a tab for a page that must not load in the target
// tab's own window: the window of the target tab's opener if that is a normal window, else the last
// focused normal window. Undefined when there is none, so the caller creates a window.
export function chooseNormalWindowId(opener: WindowRef | undefined, lastFocusedNormal: WindowRef | undefined): number | undefined {
    if (opener?.type === "normal" && typeof opener.id === "number") return opener.id;
    if (lastFocusedNormal?.type === "normal" && typeof lastFocusedNormal.id === "number") return lastFocusedNormal.id;
    return undefined;
}

// The type of the window that holds the tab, or undefined when it cannot be found out
async function windowTypeOf(tab: chrome.tabs.Tab | undefined): Promise<string | undefined> {
    if (!tab || typeof tab.windowId !== "number") return undefined;
    try {
        return (await chrome.windows.get(tab.windowId)).type;
    } catch {
        return undefined;
    }
}

// Loads a URL in the target tab. When that tab is in a window that is not a normal browser window,
// the URL opens in a new tab of a normal window instead and the sign-in window is left as it is.
export async function updateTargetTabUrl(url: string) {
    const tab = await getTargetTab();
    const type = await windowTypeOf(tab);
    if (type !== undefined && type !== "normal") {
        await createTabNearTarget({ url });
    } else if (tab?.id !== undefined) {
        await chrome.tabs.update(tab.id, { url });
    } else {
        await chrome.tabs.update({ url });
    }
}

// Opens a new tab next to the target tab, when that is in a normal browser window. When it is in
// another kind of window (which should not receive tabs) the tab goes to the window of the target's
// opener, or the last focused normal window, or a new normal window. If the target's window cannot
// be found out the browser chooses.
export async function createTabNearTarget(createProperties: chrome.tabs.CreateProperties) {
    try {
        const tab = await getTargetTab();
        const type = await windowTypeOf(tab);
        if (type === "normal") {
            return await chrome.tabs.create({ ...createProperties, windowId: tab.windowId });
        }
        if (type !== undefined) {
            let opener: WindowRef | undefined;
            if (typeof tab.openerTabId === "number") {
                try {
                    const openerTab = await chrome.tabs.get(tab.openerTabId);
                    opener = await chrome.windows.get(openerTab.windowId);
                } catch {
                    // The opener has gone
                }
            }
            let lastFocused: WindowRef | undefined;
            if (chooseNormalWindowId(opener, undefined) === undefined) {
                try {
                    lastFocused = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
                } catch {
                    // No normal window
                }
            }
            const windowId = chooseNormalWindowId(opener, lastFocused);
            if (windowId !== undefined) {
                return await chrome.tabs.create({ ...createProperties, windowId });
            }
            const created = await chrome.windows.create({ type: "normal", url: createProperties.url });
            return created?.tabs?.[0];
        }
    } catch {
        // Fall through to the default
    }
    return chrome.tabs.create(createProperties);
}
