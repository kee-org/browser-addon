// Turns the background's context into the rows the network auth window shows. Pure. Every string
// from the page, the proxy or the server is sanitised here as well as in the background, and the
// window renders text only (no v-html), so no markup can reach the page.

import type { NetworkAuthContext, NetworkAuthEntryView } from "../common/networkAuthMessages";
import { sanitiseForDisplay } from "../common/displaySanitise";

const ROW_LIMIT = 128;
const HOST_LIMIT = 256;

export interface EntryRow {
    index: number;
    title: string;
    // "" when the entry has no username value.
    username: string;
    // "database / group", or whichever part is present, or "".
    location: string;
    // A data: URL for the icon, or null when the icon data is missing or not plain base64.
    iconSrc: string | null;
}

export interface EmbeddedWarning {
    key: string;
    subs: string[];
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function iconSourceOf(data: string): string | null {
    return BASE64.test(data) ? "data:image/png;base64," + data : null;
}

function locationOf(entry: NetworkAuthEntryView): string {
    const db = sanitiseForDisplay(entry.dbName, ROW_LIMIT);
    const group = sanitiseForDisplay(entry.groupPath, ROW_LIMIT);
    if (db !== "" && group !== "") return db + " / " + group;
    return db !== "" ? db : group;
}

export function entryRows(context: NetworkAuthContext): EntryRow[] {
    return context.entries.map(entry => ({
        index: entry.index,
        title: sanitiseForDisplay(entry.title, ROW_LIMIT),
        username: sanitiseForDisplay(entry.username, ROW_LIMIT),
        location: locationOf(entry),
        iconSrc: iconSourceOf(entry.iconImageData)
    }));
}

// The host the heading names: the proxy when the challenge comes from one, otherwise the website.
export function headlineHost(context: NetworkAuthContext): string {
    const host = context.isProxy && context.proxyHost ? context.proxyHost : context.host;
    return sanitiseForDisplay(host, HOST_LIMIT);
}

// Shown when the request comes from content embedded in a page rather than from the page itself.
// Returns null for requests made by the top-level page.
export function embeddedWarning(context: NetworkAuthContext): EmbeddedWarning | null {
    if (!context.embedded) return null;
    const pageHost = context.pageHost ? sanitiseForDisplay(context.pageHost, HOST_LIMIT) : "";
    if (pageHost === "") return { key: "network_auth_embedded_warning_no_page", subs: [] };
    return { key: "network_auth_embedded_warning", subs: [pageHost] };
}

// The database name a typed login would be saved in, sanitised for display, or null when saving is
// not available. The window puts it into the "Save in $1" checkbox label as text.
export function saveTargetName(context: NetworkAuthContext): string | null {
    if (context.saveTarget === null) return null;
    return sanitiseForDisplay(context.saveTarget, ROW_LIMIT);
}
