import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as types from "../store/mutation-types";
import { createDefaultState, defaults, type KeeState } from "../store/KeeState";
import { Mutation } from "../store/Mutation";
import { SaveState } from "../common/SaveState";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { Group } from "../common/model/Group";
import { Database } from "../common/model/Database";
import { EntrySummary } from "../common/model/EntrySummary";
import { KeeNotification } from "../common/KeeNotification";
import { SessionType } from "../common/SessionType";
import {
    PAGE_DATABASE_FIELDS,
    PAGE_MUTATION_TYPES,
    PAGE_STATE_FIELDS,
    pageDatabasesOf,
    pageMutationOf,
    pageStateOf
} from "../background/pageState";

const SECRET_PASSWORD = "SECRET-PASSWORD-7f3a";
const SECRET_GENERATED = "SECRET-GENERATED-91bc";
const SECRET_SEARCH = "SECRET-SEARCH-22de";
const SECRET_NOTIFICATION = "SECRET-NOTIFICATION-5a10";
const SECRET_USERNAME = "SECRET-USER-c0ffee";
const SECRET_SUBMITTED = "SECRET-SUBMITTED-8e8e";
const SECRET_GROUP = "SECRET-GROUP-0b0b";
const SECRET_ENTRY_TITLE = "SECRET-ENTRY-TITLE-4d4d";
const SECRETS = [
    SECRET_PASSWORD,
    SECRET_GENERATED,
    SECRET_SEARCH,
    SECRET_NOTIFICATION,
    SECRET_USERNAME,
    SECRET_SUBMITTED,
    SECRET_GROUP,
    SECRET_ENTRY_TITLE
];

// A state that holds every kind of sensitive data the background keeps.
function richState(): KeeState {
    const secretEntry = new Entry({
        title: SECRET_ENTRY_TITLE,
        fields: [
            new Field({ name: "Username", value: SECRET_USERNAME, type: "text" } as Partial<Field>),
            new Field({ name: "Password", value: SECRET_PASSWORD, type: "password" } as Partial<Field>)
        ]
    } as Partial<Entry>);
    const saveState = new SaveState();
    saveState.newEntry = secretEntry;
    saveState.originalEntry = secretEntry;
    saveState.submittedData = { username: SECRET_SUBMITTED, password: SECRET_SUBMITTED } as never;

    const root = new Group({
        title: SECRET_GROUP,
        entrySummaries: [new EntrySummary({ uuid: "entry-1", title: SECRET_ENTRY_TITLE } as Partial<EntrySummary>)]
    });

    const state = createDefaultState();
    state.connected = true;
    state.connectedWebsocket = true;
    state.ActiveKeePassDatabaseIndex = 0;
    state.latestConnectionError = "boom";
    state.lastKeePassRPCRefresh = 1234;
    state.KeePassDatabases = [
        new Database({
            name: "Work",
            fileName: "work.kdbx",
            root,
            active: true,
            sessionType: SessionType.Websocket,
            sessionFeatures: ["KPRPC_FEATURE_DTO_V2"]
        })
    ];
    state.PasswordProfiles = [{ name: SECRET_GROUP } as never];
    state.notifications = [new KeeNotification("n", [], SECRET_NOTIFICATION, [SECRET_NOTIFICATION], "Low")];
    state.currentSearchTerm = SECRET_SEARCH;
    state.loginsFound = true;
    state.searchResults = [new EntrySummary({ uuid: SECRET_SEARCH, title: SECRET_SEARCH } as Partial<EntrySummary>)];
    state.saveState = saveState;
    state.generatedPassword = SECRET_GENERATED;
    state.entryUpdateStartedAtTimestamp = 42;
    return state;
}

// Every top-level key of KeeState, derived from a real default state (not hand-maintained).
const ALL_STATE_KEYS = Object.keys(createDefaultState());

describe("pageStateOf", () => {
    beforeEach(() => {
        // Keeps the Date inside saveEntryResult stable so default values can be compared.
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(0);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("never serialises secret data from a rich state", () => {
        const state = richState();
        const json = JSON.stringify(pageStateOf(state));
        for (const secret of SECRETS) {
            expect(json, secret).not.toContain(secret);
        }
    });

    it("copies only allow-listed top-level fields; everything else is the default", () => {
        const state = richState();
        const result = pageStateOf(state);
        const defaultsNow = createDefaultState();

        for (const key of ALL_STATE_KEYS) {
            if ((PAGE_STATE_FIELDS as readonly string[]).includes(key)) continue;
            // uuids are random per default object, so they are ignored in the comparison
            const normalise = (v: unknown) => JSON.stringify(v, (k, val) => (k === "uuid" ? undefined : val));
            expect(normalise(result[key]), key).toBe(normalise(defaultsNow[key]));
        }
        expect(result.connected).toBe(true);
        expect(result.ActiveKeePassDatabaseIndex).toBe(0);
        expect(result.entryUpdateStartedAtTimestamp).toBe(42);
    });

    it("keeps only allow-listed database fields", () => {
        const result = pageStateOf(richState());
        expect(result.KeePassDatabases).toHaveLength(1);
        const db = result.KeePassDatabases[0] as unknown as Record<string, unknown>;
        expect(Object.keys(db).sort()).toEqual([...PAGE_DATABASE_FIELDS].sort());
        expect(db.fileName).toBe("work.kdbx");
        expect(db.sessionType).toBe(SessionType.Websocket);
        expect(db.sessionFeatures).toEqual(["KPRPC_FEATURE_DTO_V2"]);
    });

    it("does not alias the input state or the shared defaults", () => {
        const state = richState();
        const defaultsBefore = JSON.stringify(defaults);
        const result = pageStateOf(state);

        expect(result).not.toBe(state);
        expect(result.KeePassDatabases).not.toBe(state.KeePassDatabases);
        expect(result.KeePassDatabases[0]).not.toBe(state.KeePassDatabases[0]);

        // Mutating the projection must not reach the live state or the defaults.
        result.KeePassDatabases[0].fileName = "changed.kdbx";
        result.notifications.push(new KeeNotification("x", [], "x", [], "Low"));
        expect(state.KeePassDatabases[0].fileName).toBe("work.kdbx");
        expect(state.notifications).toHaveLength(1);
        expect(JSON.stringify(defaults)).toBe(defaultsBefore);
        expect(defaults.notifications).toEqual([]);
    });
});

describe("pageMutationOf", () => {
    // Derived from the real export, so a newly added mutation type appears here automatically.
    const allTypes = Object.values(types) as string[];

    // The explicit classification of every mutation type that is NOT sent to page ports.
    // Together with PAGE_MUTATION_TYPES this must cover allTypes exactly.
    const NOT_SENT_TO_PAGE = [
        types.addNotification,
        types.removeFieldFromActiveEntry,
        types.updateConnectedWebsocket,
        types.updateConnectedKeeVaultDesktop,
        types.updateCurrentSearchTerm,
        types.updateGeneratedPassword,
        types.updateLastKeePassRPCRefresh,
        types.updateLatestConnectionError,
        types.updateLoginsFound,
        types.updateNotifications,
        types.updatePasswordProfiles,
        types.updateSaveEntryResult,
        types.updateSaveState,
        types.updateSearchResultWithFullDetails,
        types.updateSearchResults,
        types.updateSiteRules,
        types.updateSubmittedData
    ];

    it("classifies every mutation type exactly once", () => {
        const classified = [...PAGE_MUTATION_TYPES, ...NOT_SENT_TO_PAGE].sort();
        expect(classified).toEqual([...allTypes].sort());
        expect(new Set(classified).size).toBe(classified.length);
    });

    it.each(allTypes)("%s is passed through or dropped according to its classification", type => {
        const payload = type === types.updateKeePassDatabases ? [] : "sample";
        const mutation = new Mutation(type, payload);
        const result = pageMutationOf(mutation);
        if (PAGE_MUTATION_TYPES.includes(type)) {
            expect(result).not.toBeNull();
            expect(result.type).toBe(type);
        } else {
            expect(result).toBeNull();
        }
    });

    it("passes the allowed scalar mutations through unchanged", () => {
        for (const type of [
            types.updateActiveKeePassDatabaseIndex,
            types.updateConnected,
            types.updateEntryUpdateStartedAtTimestamp
        ]) {
            const mutation = new Mutation(type, 1);
            expect(pageMutationOf(mutation)).toBe(mutation);
        }
    });

    it("reduces the databases payload", () => {
        const state = richState();
        const mutation = new Mutation(types.updateKeePassDatabases, state.KeePassDatabases);
        const result = pageMutationOf(mutation);
        expect(result.type).toBe(types.updateKeePassDatabases);
        expect(result.payload).toEqual(pageDatabasesOf(state.KeePassDatabases));
        expect(JSON.stringify(result)).not.toContain(SECRET_ENTRY_TITLE);
        expect(JSON.stringify(result)).not.toContain(SECRET_GROUP);
        expect(JSON.stringify(result)).not.toContain(SECRET_PASSWORD);
    });
});

// Guard: the page content script may only read KeeState fields that are on the allow-list.
describe("page code KeeState guard", () => {
    const PAGE_DIR = fileURLToPath(new URL("../page", import.meta.url));

    function listSourceFiles(dir: string): string[] {
        const out: string[] = [];
        for (const name of readdirSync(dir)) {
            const full = join(dir, name);
            if (statSync(full).isDirectory()) {
                out.push(...listSourceFiles(full));
            } else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) {
                out.push(full);
            }
        }
        return out;
    }

    // Matches `.state.field` and `.state?.field`, which covers `store.state`, `this.store.state`
    // and `store?.state?.field`. Destructuring or passing the whole state is caught separately.
    const FIELD_READ = /\.state\??\.([A-Za-z_$][\w$]*)/g;
    const WHOLE_STATE_READ = /\.state\b(?!\??\.)/g;

    function scan() {
        const fields = new Set<string>();
        const wholeStateReads: string[] = [];
        for (const file of listSourceFiles(PAGE_DIR)) {
            const text = readFileSync(file, "utf8");
            for (const m of text.matchAll(FIELD_READ)) fields.add(m[1]);
            for (const m of text.matchAll(WHOLE_STATE_READ)) {
                wholeStateReads.push(file + " @" + m.index);
            }
        }
        return { fields, wholeStateReads };
    }

    it("finds the page's state reads (the guard cannot go blind)", () => {
        const { fields } = scan();
        expect(fields.size).toBeGreaterThan(0);
        expect(fields).toContain("KeePassDatabases");
        expect(fields).toContain("connected");
    });

    it("only reads allow-listed KeeState fields from page code", () => {
        const { fields } = scan();
        const notAllowed = [...fields].filter(f => !(PAGE_STATE_FIELDS as readonly string[]).includes(f));
        expect(
            notAllowed,
            "Page content script reads KeeState field(s) that are not in PAGE_STATE_FIELDS " +
            "(src/background/pageState.ts). Those fields are NOT sent to page frames, so add the " +
            "field to the allow-list deliberately (and PAGE_DATABASE_FIELDS / pageMutationOf if needed)."
        ).toEqual([]);
    });

    it("does not pass the whole state object around in page code", () => {
        const { wholeStateReads } = scan();
        expect(
            wholeStateReads,
            "Page code must access KeeState fields one by one so the allow-list can be checked."
        ).toEqual([]);
    });
});

describe("sign-in flow data stays out of page state", () => {
    it("has no page state field or mutation type that mentions the flow", () => {
        expect(PAGE_STATE_FIELDS.filter(f => /flow/i.test(f))).toEqual([]);
        expect(PAGE_MUTATION_TYPES.filter(t => /flow/i.test(t))).toEqual([]);
    });
});
