import { describe, expect, it } from "vitest";
import { embeddedWarning, entryRows, headlineHost, saveTargetName } from "../dialogs/networkAuthView";
import { parseToDialog, type NetworkAuthContext, type NetworkAuthEntryView } from "../common/networkAuthMessages";

const ICON = "iVBORw0KGgo=";

function entry(overrides: Partial<NetworkAuthEntryView> = {}): NetworkAuthEntryView {
    return { index: 0, title: "Site", username: "alice", dbName: "Main", groupPath: "Root", iconImageData: ICON, ...overrides };
}

function context(overrides: Partial<NetworkAuthContext> = {}): NetworkAuthContext {
    return {
        kind: "context",
        mode: "choose",
        entries: [entry()],
        host: "login.example.com",
        url: "https://login.example.com/private",
        realm: "Members",
        isProxy: false,
        proxyHost: null,
        embedded: false,
        pageHost: null,
        rejected: false,
        requestCount: 1,
        saveTarget: null,
        unlocking: false,
        ...overrides
    };
}

describe("entryRows", () => {
    it("keeps the index and the display fields of each entry", () => {
        const [row] = entryRows(context({ entries: [entry({ index: 3, title: "Bank", username: "bob" })] }));
        expect(row).toEqual({
            index: 3,
            title: "Bank",
            username: "bob",
            location: "Main / Root",
            iconSrc: "data:image/png;base64," + ICON
        });
    });

    it("sanitises control and bidi characters from every text field", () => {
        const [row] = entryRows(
            context({
                entries: [entry({ title: "\u0007Ba‮nk", username: "a⁦lice", dbName: "Ma\u0000in", groupPath: "Ro‎ot" })]
            })
        );
        expect(row.title).toBe("Bank");
        expect(row.username).toBe("alice");
        expect(row.location).toBe("Main / Root");
    });

    it("limits long text", () => {
        const [row] = entryRows(context({ entries: [entry({ title: "x".repeat(500) })] }));
        expect(row.title).toHaveLength(128);
    });

    it("an entry without a username has an empty username", () => {
        const [row] = entryRows(context({ entries: [entry({ username: "" })] }));
        expect(row.username).toBe("");
    });

    it("location shows whichever of database and group is present", () => {
        const [onlyDb] = entryRows(context({ entries: [entry({ groupPath: "" })] }));
        const [onlyGroup] = entryRows(context({ entries: [entry({ dbName: "" })] }));
        const [neither] = entryRows(context({ entries: [entry({ dbName: "", groupPath: "" })] }));
        expect(onlyDb.location).toBe("Main");
        expect(onlyGroup.location).toBe("Root");
        expect(neither.location).toBe("");
    });

    it("icon data that is not plain base64 gives no icon", () => {
        const [row] = entryRows(context({ entries: [entry({ iconImageData: 'x" onerror="alert(1)' })] }));
        expect(row.iconSrc).toBeNull();
    });

    it("empty icon data gives no icon", () => {
        const [row] = entryRows(context({ entries: [entry({ iconImageData: "" })] }));
        expect(row.iconSrc).toBeNull();
    });

    it("no row carries a password or any other field", () => {
        const rows = entryRows(context({ entries: [entry({ title: "t" })] }));
        expect(Object.keys(rows[0]).sort()).toEqual(["iconSrc", "index", "location", "title", "username"]);
    });

    it("returns one row per entry in context order", () => {
        const rows = entryRows(context({ entries: [entry({ index: 0, title: "A" }), entry({ index: 1, title: "B" })] }));
        expect(rows.map(r => [r.index, r.title])).toEqual([
            [0, "A"],
            [1, "B"]
        ]);
    });
});

describe("headlineHost", () => {
    it("is the website host for a site challenge", () => {
        expect(headlineHost(context())).toBe("login.example.com");
    });

    it("is the proxy host for a proxy challenge that names the proxy", () => {
        expect(headlineHost(context({ isProxy: true, proxyHost: "proxy.example:3128" }))).toBe("proxy.example:3128");
    });

    it("falls back to the website host for a proxy with no proxy host", () => {
        expect(headlineHost(context({ isProxy: true, proxyHost: null }))).toBe("login.example.com");
    });

    it("sanitises the host", () => {
        expect(headlineHost(context({ host: "log\u202Ein.example" }))).toBe("login.example");
    });
});

describe("embeddedWarning", () => {
    it("is null for the top-level page", () => {
        expect(embeddedWarning(context({ embedded: false, pageHost: "page.example" }))).toBeNull();
    });

    it("names the page when it is known", () => {
        expect(embeddedWarning(context({ embedded: true, pageHost: "page.example" }))).toEqual({
            key: "network_auth_embedded_warning",
            subs: ["page.example"]
        });
    });

    it("uses the no-page wording when the page is unknown", () => {
        expect(embeddedWarning(context({ embedded: true, pageHost: null }))).toEqual({
            key: "network_auth_embedded_warning_no_page",
            subs: []
        });
    });

    it("sanitises the page host", () => {
        const warning = embeddedWarning(context({ embedded: true, pageHost: "page\u0007.example" }));
        expect(warning?.subs).toEqual(["page.example"]);
    });
});

describe("saveTargetName", () => {
    it("is null when saving is not available", () => {
        expect(saveTargetName(context({ saveTarget: null }))).toBeNull();
    });

    it("is the database name", () => {
        expect(saveTargetName(context({ saveTarget: "Personal" }))).toBe("Personal");
    });

    it("is sanitised and limited", () => {
        expect(saveTargetName(context({ saveTarget: "Per\u202Esonal\u0007" }))).toBe("Personal");
        expect(saveTargetName(context({ saveTarget: "d".repeat(500) }))?.length).toBe(128);
    });

    it("an empty database name is an empty string, not null", () => {
        expect(saveTargetName(context({ saveTarget: "" }))).toBe("");
    });
});

describe("the context used in these tests is a valid dialog message", () => {
    it("passes parseToDialog", () => {
        expect(parseToDialog(context())).not.toBeNull();
    });
});
