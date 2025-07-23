// True while the extension that injected this content script is still running. After an update,
// reload, disable or removal the old content script is orphaned and any access to chrome.runtime
// throws "Extension context invalidated", so callers use this to stop their work.
export function extensionContextAlive(): boolean {
    try {
        return !!chrome.runtime?.id;
    } catch {
        return false;
    }
}
