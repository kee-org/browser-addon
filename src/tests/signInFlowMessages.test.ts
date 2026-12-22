import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameState } from "../common/FrameState";
import { configManager } from "../common/ConfigManager";
import { Entry } from "../common/model/Entry";
import { Field } from "../common/model/Field";
import { signInFlow } from "../background/signInFlow";
import { siteKey } from "../common/sameSite";
import { Action } from "../common/Action";

// The handler reaches the Kee singleton, which would start the background runtime. A plain object
// with the fields the handler reads is enough.
const { fakeKee } = vi.hoisted(() => ({
    fakeKee: {
        tabStates: new Map<number, any>(),
        framePorts: new Map<number, any>(),
        findLogins: null as any,
        foregroundTabId: 1,
        // The toolbar popup works on the foreground tab (see Kee.popupTargetTabId)
        popupTargetTabId: (): number => fakeKee.foregroundTabId,
        persistentTabStates: new Map<number, any>(),
        store: {
            state: {
                KeePassDatabases: [{ fileName: "a.kdbx" }],
                connected: true,
                entryUpdateStartedAtTimestamp: 0
            }
        },
        configureBrowserActionIcon: null as any,
        scheduleBrowserActionUpdate: null as any
    }
}));

vi.mock("../background/KF", () => ({ kee: fakeKee }));

import { browserPopupMessageHandler, pageMessageHandler } from "../background/messageHandlers";

const PAGE_A = "https://login.example.com/step2";
const PAGE_B = "https://other.example.net/login";

function entry(uuid: string, dbFileName = "a.kdbx"): Entry {
    return new Entry({
        uuid,
        title: "Entry " + uuid,
        URLs: ["https://login.example.com/"],
        database: { fileName: dbFileName } as any
    } as Partial<Entry>);
}

function port(frameId: number, url: string) {
    return {
        sender: { tab: { id: 1 }, frameId, url },
        postMessage: vi.fn()
    };
}

function field(name: string, type: string, value: string) {
    return new Field({ name, type, value } as Partial<Field>);
}

function submitted(url: string, username: string | null) {
    const fields = [field("password", "password", "SECRET-PW-1")];
    if (username !== null) fields.unshift(field("user", "text", username));
    return { url, fields, title: "", isPasswordChangeForm: false, isRegistrationForm: false };
}

function submitStep(overrides: Record<string, unknown> = {}) {
    return {
        formSignature: "text:user|password:pass",
        roles: ["username", "password"],
        trusted: true,
        autoSubmitted: false,
        ...overrides
    };
}

function usernameOnly(url: string, username: string) {
    return {
        url,
        fields: [field("user", "text", username)],
        title: "",
        isPasswordChangeForm: false,
        isRegistrationForm: false
    };
}

function passwordOnly(url: string, password = "SECRET-PW-2") {
    return {
        url,
        fields: [field("password", "password", password)],
        title: "",
        isPasswordChangeForm: false,
        isRegistrationForm: false
    };
}

let savedConfig: any;

beforeEach(() => {
    signInFlow.clearAll();
    savedConfig = configManager.current;
    configManager.current = {
        ...savedConfig,
        rememberSignInFlow: true,
        notificationCountSavePassword: 99
    } as any;
    fakeKee.findLogins = vi.fn(async () => []);
    fakeKee.configureBrowserActionIcon = vi.fn();
    fakeKee.scheduleBrowserActionUpdate = vi.fn();
    fakeKee.persistentTabStates = new Map();
    fakeKee.tabStates = new Map([
        [
            1,
            {
                frames: new Map([
                    [0, new FrameState()],
                    [2, new FrameState()]
                ]),
                framePorts: new Map()
            }
        ]
    ]);
});

afterEach(() => {
    configManager.current = savedConfig;
});

// Runs a findMatches request from a frame and returns the reply it was sent.
async function findMatches(p: ReturnType<typeof port>, results: Entry[]) {
    fakeKee.findLogins = vi.fn(async () => results);
    await pageMessageHandler.call(p as any, { findMatches: { uri: p.sender.url } } as any);
    return p.postMessage.mock.calls.at(-1)[0];
}

describe("matched-entry count on the toolbar badge", () => {
    it("clears the frame's entries on a search and updates the badge", async () => {
        const p = port(0, PAGE_A);
        fakeKee.tabStates.get(1).frames.get(0).entries = [entry("old")];
        await findMatches(p, [entry("e1")]);
        expect(fakeKee.tabStates.get(1).frames.get(0).entries).toEqual([]);
        expect(fakeKee.scheduleBrowserActionUpdate).toHaveBeenCalledTimes(1);
    });

    it("records the entries the page matched and updates the badge", async () => {
        const matched = [entry("e1"), entry("e2")];
        await pageMessageHandler.call(port(2, PAGE_A) as any, { entries: matched } as any);
        expect(fakeKee.tabStates.get(1).frames.get(2).entries).toEqual(matched);
        expect(fakeKee.scheduleBrowserActionUpdate).toHaveBeenCalledTimes(1);
    });

    it("leaves the badge alone for a tab in the background", async () => {
        fakeKee.foregroundTabId = 7;
        try {
            await findMatches(port(0, PAGE_A), [entry("e1")]);
            await pageMessageHandler.call(port(0, PAGE_A) as any, { entries: [entry("e1")] } as any);
        } finally {
            fakeKee.foregroundTabId = 1;
        }
        expect(fakeKee.tabStates.get(1).frames.get(0).entries).toHaveLength(1);
        expect(fakeKee.scheduleBrowserActionUpdate).not.toHaveBeenCalled();
    });
});

describe("offered entries", () => {
    it("records the visible entries and replaces them on the next answer", async () => {
        const p = port(0, PAGE_A);
        await findMatches(p, [entry("e1"), entry("e2")]);
        expect(fakeKee.tabStates.get(1).frames.get(0).offeredEntryKeys).toEqual(
            new Set(["e1|a.kdbx", "e2|a.kdbx"])
        );

        await findMatches(p, [entry("e3")]);
        expect(fakeKee.tabStates.get(1).frames.get(0).offeredEntryKeys).toEqual(
            new Set(["e3|a.kdbx"])
        );
    });

    it("accepts an entryFilled only for an entry offered to that frame", async () => {
        const p = port(0, PAGE_A);
        await findMatches(p, [entry("e1")]);

        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e9", dbFileName: "a.kdbx", manual: true }
        } as any);
        expect(signInFlow.flowFor(1)).toBeUndefined();

        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: false }
        } as any);
        expect(signInFlow.flowFor(1)?.entry).toMatchObject({
            uuid: "e1",
            dbFileName: "a.kdbx",
            origin: "filled"
        });
    });

    it("records a manual fill as chosen", async () => {
        const p = port(0, PAGE_A);
        await findMatches(p, [entry("e1")]);
        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: true }
        } as any);
        expect(signInFlow.flowFor(1)?.entry?.origin).toBe("chosen");
    });

    it("ignores an entry offered to a different frame", async () => {
        await findMatches(port(0, PAGE_A), [entry("e1")]);
        await pageMessageHandler.call(port(2, PAGE_A) as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: true }
        } as any);
        expect(signInFlow.flowFor(1)).toBeUndefined();
    });
});

describe("flowHint in findMatchesResult", () => {
    it("includes the entry only when it is in that reply", async () => {
        const p = port(0, PAGE_A);
        await findMatches(p, [entry("e1"), entry("e2")]);
        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: true }
        } as any);

        const withEntry = await findMatches(p, [entry("e1"), entry("e2")]);
        expect(withEntry.flowHint.entry).toEqual({
            uuid: "e1",
            dbFileName: "a.kdbx",
            origin: "chosen"
        });
        expect(withEntry.flowHint.expectedStep).toBe(1);

        const withoutEntry = await findMatches(p, [entry("e2")]);
        expect(withoutEntry.flowHint.entry).toBeUndefined();
    });

    it("sends no flow hint when rememberSignInFlow is off", async () => {
        const p = port(0, PAGE_A);
        await findMatches(p, [entry("e1")]);
        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: true }
        } as any);
        expect(signInFlow.flowFor(1)).toBeDefined();

        configManager.current = { ...configManager.current, rememberSignInFlow: false } as any;
        signInFlow.clearAll();
        await pageMessageHandler.call(p as any, {
            entryFilled: { url: PAGE_A, uuid: "e1", dbFileName: "a.kdbx", manual: true }
        } as any);
        expect(signInFlow.flowFor(1)).toBeUndefined();

        const reply = await findMatches(p, [entry("e1")]);
        expect(reply.flowHint).toBeUndefined();
        expect(reply.findMatchesResult).toHaveLength(1);
    });

    it("does not send a typed username to a frame on another site", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: submitted(PAGE_A, "alice"),
            submitStep: submitStep()
        } as any);

        const otherSite = await findMatches(port(2, PAGE_B), [entry("e1")]);
        expect(otherSite.flowHint).toBeUndefined();

        const sameSite = await findMatches(port(2, PAGE_A), [entry("e1")]);
        expect(sameSite.flowHint.username).toBe("alice");
    });
});

describe("submitted steps", () => {
    it("records the username only for a trusted submit", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: submitted(PAGE_A, "alice"),
            submitStep: submitStep({ trusted: false })
        } as any);
        expect(signInFlow.flowFor(1)?.steps).toHaveLength(1);
        expect(signInFlow.flowFor(1)?.username).toBeUndefined();

        signInFlow.clearAll();
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: submitted(PAGE_A, "alice"),
            submitStep: submitStep({ trusted: true })
        } as any);
        expect(signInFlow.flowFor(1)?.steps).toHaveLength(1);
        expect(signInFlow.flowFor(1)?.username).toMatchObject({ value: "alice", origin: "typed" });
    });

    it("records the step before the save lookup finishes", async () => {
        let release: (value: Entry[]) => void;
        fakeKee.findLogins = vi.fn(
            () => new Promise<Entry[]>(resolve => (release = resolve))
        );

        const pending = pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: submitted(PAGE_A, "alice"),
            submitStep: submitStep()
        } as any);

        expect(fakeKee.findLogins).toHaveBeenCalled();
        expect(signInFlow.flowFor(1)?.steps).toHaveLength(1);

        release([]);
        await pending;
    });

    it("completes the flow when a filled login with a password is submitted", async () => {
        const p = port(0, PAGE_A);
        await pageMessageHandler.call(p as any, {
            filledLoginSubmitted: { url: PAGE_A, username: "alice" },
            submitStep: submitStep({
                filledEntry: { uuid: "e1", dbFileName: "a.kdbx" }
            })
        } as any);

        const flow = signInFlow.flowFor(1);
        expect(flow?.completedAt).toBeDefined();
        expect(flow?.steps).toHaveLength(1);
        expect(flow?.username).toMatchObject({ value: "alice", origin: "filled" });
    });

    it("does not complete the flow for a step without a password", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            filledLoginSubmitted: { url: PAGE_A, username: "alice" },
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        expect(signInFlow.flowFor(1)?.completedAt).toBeUndefined();
    });

    it("leaves the flow alone for messages without submitStep", async () => {
        const p = port(0, PAGE_A);
        await pageMessageHandler.call(p as any, {
            submittedData: submitted(PAGE_A, "alice")
        } as any);
        // The save offer is still recorded as before.
        expect(fakeKee.persistentTabStates.get(1).items).toHaveLength(1);
        expect(signInFlow.flowFor(1)).toBeUndefined();

        await pageMessageHandler.call(p as any, {
            filledLoginSubmitted: { url: PAGE_A, username: "alice" }
        } as any);
        expect(signInFlow.flowFor(1)).toBeUndefined();
    });
});

describe("merging the username of an earlier step", () => {
    it("stores a password-only step with the username typed on the first step", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        const items = fakeKee.persistentTabStates.get(1).items;
        expect(items).toHaveLength(1);
        const stored = items[0].submittedData;
        expect(stored.fields.map((f: Field) => f.type)).toEqual(["text", "password"]);
        expect(stored.fields[0].value).toBe("alice");
        expect(stored.usernameCarriedFrom).toEqual({ site: siteKey(PAGE_A), step: 1 });
        expect(items[0].quiet).toBeUndefined();
    });

    it("does not change the submitted data the page sent", async () => {
        const sent = passwordOnly(PAGE_A);
        const before = JSON.stringify(sent.fields);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: sent,
            submitStep: submitStep({ roles: ["password"] })
        } as any);
        expect(JSON.stringify(sent.fields)).toBe(before);
        expect(sent).not.toHaveProperty("usernameCarriedFrom");
    });

    it("does not merge across sites", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_B) as any, {
            submittedData: passwordOnly(PAGE_B),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.fields.map((f: Field) => f.type)).toEqual(["password"]);
        expect(stored.usernameCarriedFrom).toBeUndefined();
    });

    it("does not merge when the password step has its own username", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: submitted(PAGE_A, "bob"),
            submitStep: submitStep()
        } as any);

        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.fields[0].value).toBe("bob");
        expect(stored.usernameCarriedFrom).toBeUndefined();
    });

    it("does not merge when rememberSignInFlow is off", async () => {
        configManager.current = { ...configManager.current, rememberSignInFlow: false } as any;
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        expect(signInFlow.flowFor(1)).toBeUndefined();
        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.fields.map((f: Field) => f.type)).toEqual(["password"]);
        expect(stored.usernameCarriedFrom).toBeUndefined();
    });

    it("completes the flow when the merged submit is already known", async () => {
        fakeKee.findLogins = vi.fn(async () => [
            new Entry({
                uuid: "e1",
                URLs: [PAGE_A],
                fields: [field("user", "text", "alice"), field("password", "password", "SECRET-PW-2")],
                database: { fileName: "a.kdbx" } as any
            } as Partial<Entry>)
        ]);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        expect(signInFlow.flowFor(1)?.completedAt).toBeDefined();
        expect(fakeKee.persistentTabStates.get(1).items).toHaveLength(0);
    });
});

describe("quiet username-only offers", () => {
    let notificationCreate: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        notificationCreate = vi.fn();
        (globalThis as any).chrome.notifications = { create: notificationCreate };
    });

    afterEach(() => {
        delete (globalThis as any).chrome.notifications;
    });

    it("keeps the username-only offer but raises no notification and marks it quiet", async () => {
        configManager.current = { ...configManager.current, notificationCountSavePassword: 0 } as any;
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);

        const items = fakeKee.persistentTabStates.get(1).items;
        expect(items).toHaveLength(1);
        expect(items[0].quiet).toBe(true);
        expect(items[0].submittedData.fields[0].value).toBe("alice");
        expect(notificationCreate).not.toHaveBeenCalled();
        expect(configManager.current.notificationCountSavePassword).toBe(0);
    });

    it("the password submit that follows is not quiet and still notifies", async () => {
        configManager.current = { ...configManager.current, notificationCountSavePassword: 0 } as any;
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        const items = fakeKee.persistentTabStates.get(1).items;
        expect(items).toHaveLength(1);
        expect(items[0].quiet).toBeUndefined();
        expect(notificationCreate).toHaveBeenCalledTimes(1);
    });

    it("a username-only submit without a flow is still a normal offer", async () => {
        configManager.current = { ...configManager.current, notificationCountSavePassword: 0 } as any;
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice")
        } as any);

        const items = fakeKee.persistentTabStates.get(1).items;
        expect(items[0].quiet).toBeUndefined();
        expect(notificationCreate).toHaveBeenCalledTimes(1);
    });
});

describe("withdrawing a pending offer", () => {
    function pendingFor(url: string, username: string) {
        return {
            itemType: "submittedData",
            submittedData: usernameOnly(url, username),
            creationDate: new Date()
        };
    }

    it("falls back to the flow username when the filled submit has none", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        // A pending offer for a different account on the same site must survive.
        fakeKee.persistentTabStates.set(1, { items: [pendingFor(PAGE_A, "bob")] });

        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            filledLoginSubmitted: { url: PAGE_A },
            submitStep: submitStep({ roles: ["password"] })
        } as any);
        expect(fakeKee.persistentTabStates.get(1).items).toHaveLength(1);
    });

    it("without rememberSignInFlow a filled submit with no username withdraws by site alone", async () => {
        configManager.current = { ...configManager.current, rememberSignInFlow: false } as any;
        fakeKee.persistentTabStates.set(1, { items: [pendingFor(PAGE_A, "bob")] });

        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            filledLoginSubmitted: { url: PAGE_A }
        } as any);
        expect(fakeKee.persistentTabStates.get(1).items).toHaveLength(0);
    });
});

describe("Action.ForgetSignInFlow", () => {
    it("clears the flow and asks every frame of the tab to detect forms again", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        expect(signInFlow.flowFor(1)).toBeDefined();

        const frame0 = { postMessage: vi.fn() };
        const frame2 = { postMessage: vi.fn() };
        const dead = {
            postMessage: vi.fn(() => {
                throw new Error("port closed");
            })
        };
        const after = { postMessage: vi.fn() };
        fakeKee.tabStates.get(1).framePorts = new Map<number, any>([
            [0, frame0],
            [2, frame2],
            [3, dead],
            [4, after]
        ]);

        await browserPopupMessageHandler.call({} as any, {
            action: Action.ForgetSignInFlow
        } as any);

        expect(signInFlow.flowFor(1)).toBeUndefined();
        expect(frame0.postMessage).toHaveBeenCalledWith({ action: Action.DetectForms });
        expect(frame2.postMessage).toHaveBeenCalledWith({ action: Action.DetectForms });
        expect(dead.postMessage).toHaveBeenCalled();
        expect(after.postMessage).toHaveBeenCalledWith({ action: Action.DetectForms });
    });

    it("does nothing to the flow of another tab", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        fakeKee.foregroundTabId = 7;
        await browserPopupMessageHandler.call({} as any, {
            action: Action.ForgetSignInFlow
        } as any);
        fakeKee.foregroundTabId = 1;
        expect(signInFlow.flowFor(1)).toBeDefined();
    });
});

describe("sign-in steps on the stored fields", () => {
    it("a merged two-step submit stores the username with step 1 and the password with step 2", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.fields.map((f: Field) => [f.type, f.step])).toEqual([
            ["text", 1],
            ["password", 2]
        ]);
    });

    it("a submit that did not merge stores no steps", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: usernameOnly(PAGE_A, "alice"),
            submitStep: submitStep({ roles: ["username"] })
        } as any);
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: { ...passwordOnly(PAGE_A), fields: [field("user", "text", "bob"), field("password", "password", "SECRET-PW-3")] },
            submitStep: submitStep({ roles: ["username", "password"] })
        } as any);

        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.usernameCarriedFrom).toBeUndefined();
        expect(stored.fields.every((f: Field) => f.step === undefined)).toBe(true);
    });

    it("a password submit with no earlier username stores no steps", async () => {
        await pageMessageHandler.call(port(0, PAGE_A) as any, {
            submittedData: passwordOnly(PAGE_A),
            submitStep: submitStep({ roles: ["password"] })
        } as any);

        const stored = fakeKee.persistentTabStates.get(1).items[0].submittedData;
        expect(stored.fields.every((f: Field) => f.step === undefined)).toBe(true);
    });
});

