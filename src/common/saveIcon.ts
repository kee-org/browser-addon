import type { Entry } from "./model/Entry";
import type { Icon } from "./model/Icon";
import { sameSite } from "./sameSite";

// The standard KeePass key icon, which entries have when they use no icon of their own. Only v2
// servers identify it (index "0"); v1 entries carry base64 only and are never treated as default.
export function isDefaultKeyIcon(icon: Icon | null | undefined): boolean {
    return icon?.index === "0";
}

// The icon to send when an entry is created or updated.
// Creates use the favicon when there is one. Updates only replace the entry's icon when it is still
// the default key icon and the favicon came from a page on the same site as one of its URLs.
// Otherwise the entry's own icon is sent back unchanged. On v1 an update therefore never applies a
// favicon, because v1 cannot identify the default icon.
export function iconForSave(args: {
    isUpdate: boolean;
    saveFavicons: boolean;
    favicon?: string | null;
    faviconPageUrl?: string | null;
    entry: Entry;
}): Icon | null {
    const { isUpdate, saveFavicons, favicon, faviconPageUrl, entry } = args;
    const haveFavicon = saveFavicons && !!favicon;

    if (!isUpdate) {
        return haveFavicon ? { version: 1, iconImageData: favicon } : null;
    }

    const applyFavicon =
        haveFavicon &&
        isDefaultKeyIcon(entry.icon) &&
        !!faviconPageUrl &&
        (entry.URLs ?? []).some(url => sameSite(faviconPageUrl, url));
    if (applyFavicon) {
        return { version: 1, iconImageData: favicon };
    }
    return entry.icon ?? null;
}
