// Shows, closes and refocuses the consent surface and the windows the passkey flow uses (PASSKEYS_PLAN
// 11.1, F-13, PASSKEYS_V2 4.1). The consent page is shown in the toolbar popup of the request's tab when
// the browser allows it, and in a popup window otherwise. The browser APIs are injected, so this module
// has no global dependencies.

export interface WindowsApi {
    create(info: { type: "popup"; focused: boolean; width: number; height: number; url: string }): Promise<{ id?: number }>;
    remove(windowId: number): Promise<void>;
    update(windowId: number, info: { focused: boolean }): Promise<unknown>;
}

// The toolbar popup calls (chrome.action). setPopup overrides the popup of one tab only.
export interface ActionApi {
    setPopup(details: { tabId: number; popup: string }): Promise<unknown>;
    openPopup(options: { windowId: number }): Promise<unknown>;
}

export interface TabsApi {
    update(tabId: number, info: { active: boolean }): Promise<unknown>;
}

// Sized for the fallback window. The toolbar popup sizes itself to the page, within the browser's limits.
export const CONSENT_WINDOW_WIDTH = 460;
export const CONSENT_WINDOW_HEIGHT = 560;

// Creates the popup. Throws when the browser gives no window id, so the caller can fall through.
export async function openConsentWindow(windows: WindowsApi, url: string): Promise<number> {
    const created = await windows.create({
        type: "popup",
        focused: true,
        width: CONSENT_WINDOW_WIDTH,
        height: CONSENT_WINDOW_HEIGHT,
        url
    });
    if (!created || typeof created.id !== "number") throw new Error("consent window could not be created");
    return created.id;
}

// Closing is best effort: the window may already be gone.
export async function closeConsentWindow(windows: WindowsApi, windowId: number | null): Promise<void> {
    if (windowId === null) return;
    try {
        await windows.remove(windowId);
    } catch {
        // Already closed by the user or the browser.
    }
}

// Brings the originating tab and its window to the front, so the browser's own passkey UI can run
// (F-13). Best effort; the caller checks focus through the bridge afterwards.
export async function refocusOriginatingTab(
    windows: WindowsApi,
    tabs: TabsApi,
    tabId: number,
    windowId: number | null
): Promise<void> {
    try {
        if (windowId !== null) await windows.update(windowId, { focused: true });
        await tabs.update(tabId, { active: true });
    } catch {
        // The tab or window may have gone away; the focus check then decides the outcome.
    }
}
