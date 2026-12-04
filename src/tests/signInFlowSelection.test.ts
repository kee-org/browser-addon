// @vitest-environment jsdom
// Automated fills use what the sign-in flow has established to choose among the entries: a remembered
// entry, a username the user typed, or a username the page holds. The safety gates still apply.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormFilling } from "../page/formFilling";
import { FormSaving } from "../page/formSaving";
import { FormUtils } from "../page/formsUtils";
import { MatchResult } from "../page/MatchResult";
import { Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { Entry } from "../common/model/Entry";
import { Database } from "../common/model/Database";
import { configManager } from "../common/ConfigManager";
import type { FlowHint } from "../common/signInFlowTypes";

const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
} as any;

// jsdom rejects the window object the fill code passes as the event view, so the view is dropped here
class JsdomUIEvent extends UIEvent {
    constructor(type: string, init?: UIEventInit) {
        super(type, { ...init, view: null });
    }
}

let port: { postMessage: ReturnType<typeof vi.fn> };
let formUtils: FormUtils;
let saving: FormSaving;

function messages(): any[] {
    return port.postMessage.mock.calls.map(c => c[0]);
}

function makeFormFilling(overrides: Record<string, unknown> = {}, dbs = ["db.kdbx"]): any {
    const config = {
        autoFillForms: true,
        autoFillFormsWithMultipleMatches: false,
        autoSubmitForms: false,
        autoSubmitMatchedForms: false,
        manualSubmitOverrideProhibited: false,
        ...overrides
    } as any;
    const store = {
        state: { KeePassDatabases: dbs.map(fileName => ({ fileName, sessionFeatures: [] })) }
    } as any;
    return new FormFilling(store, port as any, formUtils, saving, logger, config, vi.fn()) as any;
}

// An entry with a username (omitted when undefined) and a password, in the given database
function makeEntry(
    uuid: string,
    options: {
        username?: string;
        password?: string;
        db?: string;
        relevance?: number;
        neverAutoFill?: boolean;
    } = {}
): Entry {
    const fields: Field[] = [];
    if (options.username !== undefined) {
        fields.push(
            new Field({
                name: "Username",
                type: "text",
                value: options.username,
                locators: [new Locator({ id: "username", type: "text" })]
            })
        );
    }
    fields.push(
        new Field({
            name: "Password",
            type: "password",
            value: options.password ?? "pw-" + uuid,
            locators: [new Locator({ id: "password", type: "password" })]
        })
    );
    const entry = new Entry({
        uuid,
        database: new Database({ fileName: options.db ?? "db.kdbx" }),
        fields,
        neverAutoFill: options.neverAutoFill ?? false
    });
    entry.relevanceScore = options.relevance ?? 1;
    return entry;
}

function flow(partial: { entry?: string; dbFileName?: string; username?: string }): FlowHint {
    return {
        entry: partial.entry
            ? {
                  uuid: partial.entry,
                  dbFileName: partial.dbFileName ?? "db.kdbx",
                  origin: "chosen"
              }
            : undefined,
        username: partial.username,
        expectedStep: 2,
        priorAutoSubmits: [],
        autoSubmitLimitReached: false
    };
}

// A form with a single password field
function passwordOnlyForm() {
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="password" id="password" name="password" />
        <button type="submit" id="submit">Log in</button>
    `;
    document.body.appendChild(form);
    return { password: form.querySelector("#password") as HTMLInputElement };
}

// A username and a password field. The username can be prefilled, and hidden.
function loginForm(options: { prefilledUsername?: string; hiddenUsername?: boolean } = {}) {
    const form = document.createElement("form");
    form.innerHTML = `
        <input type="text" id="username" name="username" />
        <input type="password" id="password" name="password" />
        <button type="submit" id="submit">Log in</button>
    `;
    document.body.appendChild(form);
    const username = form.querySelector("#username") as HTMLInputElement;
    username.value = options.prefilledUsername ?? "";
    if (options.hiddenUsername) username.style.display = "none";
    // What detection records for a field when the page loads
    (username as any).keeInitialDetectedValue = username.value;
    return {
        username,
        password: form.querySelector("#password") as HTMLInputElement
    };
}

function matched(el: HTMLInputElement, type: "password" | "text"): any {
    return {
        field: new Field({
            name: el.name,
            type,
            value: "",
            locators: [new Locator({ id: el.id, name: el.name, type: el.type })]
        }),
        DOMelement: el,
        highestScore: null
    };
}

// Sets up the match result the way a scan of the form and the entry list would leave it
function prepare(
    ff: any,
    entries: Entry[],
    form: { username?: HTMLInputElement; password: HTMLInputElement }
) {
    const result = new MatchResult();
    result.forms = [form.password.form];
    result.passwordFieldsArray = [[matched(form.password, "password")]];
    result.otherFieldsArray = [form.username ? [matched(form.username, "text")] : []];
    result.usernameIndexArray = [form.username ? 0 : -1];
    result.passwordlessLoginArray = [false];
    result.fieldHintFormArray = [false];
    result.entries = [entries];
    result.formRelevanceScores = [1];
    result.mostRelevantFormIndex = 0;
    result.submitTargets = [];
    result.allMatchingLogins = entries;
    ff.matchResult = result;
    ff.semanticWhitelistCache = {};
    ff.semanticBlacklistCache = {};
    vi.spyOn(ff, "getMostRelevantForm").mockReturnValue({ bestFormIndex: 0 });
    return vi.spyOn(ff, "submitForm").mockImplementation(() => {});
}

beforeEach(() => {
    vi.stubGlobal("UIEvent", JsdomUIEvent);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 100,
        bottom: 20,
        width: 100,
        height: 20,
        toJSON() {
            return {};
        }
    } as DOMRect);
    vi.spyOn(configManager, "siteConfigFor").mockReturnValue({} as any);
    configManager.current = {
        ...(configManager.current ?? {}),
        autoFillFieldsWithExistingValue: true
    } as any;
    document.body.innerHTML = "";
    port = { postMessage: vi.fn() };
    formUtils = new FormUtils(logger);
    saving = new FormSaving(port as any, logger, formUtils);
});

afterEach(() => {
    saving?.removeAllSubmitHandlers();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the remembered entry", () => {
    it("is filled when several entries match and multiple-match fill is off", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("is ignored when it is not among the entries for this form", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "zed" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("is ignored when an entry with the same uuid is in another database", () => {
        const ff = makeFormFilling({}, ["db.kdbx", "other.kdbx"]);
        const form = passwordOnlyForm();
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "bob", dbFileName: "other.kdbx" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("is not chosen when the page holds a username that contradicts it", () => {
        const ff = makeFormFilling();
        const form = loginForm({ prefilledUsername: "alice", hiddenUsername: true });
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-alice");
        expect(form.username.value).toBe("alice");
    });

    it("is not filled when neverAutoFill is set on it", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice" }),
                makeEntry("bob", { username: "bob", neverAutoFill: true })
            ],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("is not filled when its relevance is below the threshold", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice" }),
                makeEntry("bob", { username: "bob", relevance: 0 })
            ],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("is listed first and flagged as the flow match", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice", relevance: 2 }),
                makeEntry("bob", { username: "bob" })
            ],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(true);

        const listed = messages().find(m => m && m.entries).entries;
        expect(listed.map((e: any) => e.uuid)).toEqual(["bob", "alice"]);
        expect(listed[0].isFlowMatch).toBe(true);
        expect(listed[1].isFlowMatch).toBeFalsy();
    });
});

describe("the hinted username", () => {
    it("fills the entry with the same username, ignoring case and spaces", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ username: "  BOB " });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("fills a weak match but never auto-submits it", () => {
        const ff = makeFormFilling({ autoSubmitForms: true });
        const form = passwordOnlyForm();
        const submitSpy = prepare(
            ff,
            [
                makeEntry("alice", { username: "alice@example.com" }),
                makeEntry("bob", { username: "bob@example.com" })
            ],
            form
        );
        ff.flowHint = flow({ username: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it("auto-submits a strong match when auto-submit is on", () => {
        const ff = makeFormFilling({ autoSubmitForms: true });
        const form = passwordOnlyForm();
        const submitSpy = prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ username: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
        expect(submitSpy).toHaveBeenCalledTimes(1);
    });

    it("counts two strong matches in different databases as multiple matches", () => {
        const ff = makeFormFilling({}, ["a.kdbx", "b.kdbx"]);
        const form = passwordOnlyForm();
        const submitSpy = prepare(
            ff,
            [
                makeEntry("bob-a", { username: "bob", db: "a.kdbx", relevance: 2 }),
                makeEntry("bob-b", { username: "bob", db: "b.kdbx", relevance: 1 })
            ],
            form
        );
        ff.flowHint = flow({ username: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
        expect(submitSpy).not.toHaveBeenCalled();
    });

    it("fills the first of two strong matches by relevance when multiple-match fill is on", () => {
        const ff = makeFormFilling({ autoFillFormsWithMultipleMatches: true }, [
            "a.kdbx",
            "b.kdbx"
        ]);
        const form = passwordOnlyForm();
        prepare(
            ff,
            [
                makeEntry("bob-b", { username: "bob", db: "b.kdbx", relevance: 1 }),
                makeEntry("bob-a", { username: "bob", db: "a.kdbx", relevance: 2 })
            ],
            form
        );
        ff.flowHint = flow({ username: "bob" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob-a");
    });

    it("fills nothing for an unknown username, but still shows the icons and the entries", () => {
        const ff = makeFormFilling({ autoFillFormsWithMultipleMatches: true });
        const form = passwordOnlyForm();
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice", relevance: 2 }),
                makeEntry("bob", { username: "bob" })
            ],
            form
        );
        const iconSpy = vi.spyOn(ff.keeFieldIcon, "addKeeIconToFields");
        ff.flowHint = flow({ username: "carol" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
        expect(iconSpy).toHaveBeenCalledTimes(1);
        const listed = messages().find(m => m && m.entries).entries;
        expect(listed.map((e: any) => e.uuid)).toEqual(["alice", "bob"]);
    });

    it("fills nothing when the only entry has a different username", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(ff, [makeEntry("alice", { username: "alice" })], form);
        ff.flowHint = flow({ username: "carol" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("fills the only entry as today when it has no username", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(ff, [makeEntry("one")], form);
        ff.flowHint = flow({ username: "carol" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-one");
    });
});

describe("the username the page holds", () => {
    it("picks the entry for a hidden prefilled username without any hint", () => {
        const ff = makeFormFilling();
        const form = loginForm({ prefilledUsername: "bob", hiddenUsername: true });
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
        expect(form.username.value).toBe("bob");
    });

    it("ignores a visible editable prefilled username when there is no flow", () => {
        const ff = makeFormFilling({ autoFillFormsWithMultipleMatches: true });
        const form = loginForm({ prefilledUsername: "bob" });
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice", relevance: 2 }),
                makeEntry("bob", { username: "bob" })
            ],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-alice");
    });

    it("beats the hinted username", () => {
        const ff = makeFormFilling();
        const form = loginForm({ prefilledUsername: "bob", hiddenUsername: true });
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ username: "alice" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
        expect(form.username.value).toBe("bob");
    });
});

describe("manual fills", () => {
    it("fill the entry they name, whatever the flow says", () => {
        const ff = makeFormFilling();
        const form = passwordOnlyForm();
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "bob" });

        ff.fillAndSubmit(false, 0, 0);

        expect(form.password.value).toBe("pw-alice");
        expect(messages().find(m => m && m.entries)).toBeUndefined();
    });
});

// A password-only form with extra markup before the password input, such as a hidden identifier
function passwordFormWith(extraHtml: string) {
    const form = document.createElement("form");
    form.innerHTML = `
        ${extraHtml}
        <input type="password" id="password" name="password" />
        <button type="submit" id="submit">Log in</button>
    `;
    document.body.appendChild(form);
    return { password: form.querySelector("#password") as HTMLInputElement };
}

describe("the identifier in an input the user cannot see", () => {
    it("picks the entry for a hidden identifier without any hint", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith('<input type="hidden" name="user" value="bob">');
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("does not block the normal choice when the hidden identifier matches no entry", () => {
        const ff = makeFormFilling({ autoFillFormsWithMultipleMatches: true });
        const form = passwordFormWith('<input type="hidden" name="user" value="12345">');
        prepare(
            ff,
            [
                makeEntry("alice", { username: "alice", relevance: 2 }),
                makeEntry("bob", { username: "bob" })
            ],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-alice");
    });

    it("ignores a hidden token that is not identifier-like", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith('<input type="hidden" name="csrf_token" value="bob">');
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });

    it("uses a hidden input marked with autocomplete=username", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith(
            '<input type="hidden" name="x" autocomplete="username" value="bob">'
        );
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("uses a display:none email input named identifier", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith(
            '<input type="email" name="identifier" value="bob" style="display: none">'
        );
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("overrides a remembered entry that the hidden identifier names", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith('<input type="hidden" name="user" value="bob">');
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "alice" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-bob");
    });

    it("keeps a remembered entry when the hidden identifier matches nothing", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith('<input type="hidden" name="user" value="999">');
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );
        ff.flowHint = flow({ entry: "alice" });

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("pw-alice");
    });

    it("ignores a hidden identifier with whitespace in its value", () => {
        const ff = makeFormFilling();
        const form = passwordFormWith('<input type="hidden" name="user" value=" bob ">');
        prepare(
            ff,
            [makeEntry("alice", { username: "alice" }), makeEntry("bob", { username: "bob" })],
            form
        );

        ff.fillAndSubmit(true);

        expect(form.password.value).toBe("");
    });
});

describe("the showFieldIcons setting", () => {
    function iconCalls(overrides: Record<string, unknown>) {
        const ff = makeFormFilling(overrides);
        const form = passwordOnlyForm();
        prepare(ff, [makeEntry("one")], form);
        const iconSpy = vi.spyOn(ff.keeFieldIcon, "addKeeIconToFields");
        ff.fillAndSubmit(true);
        return { iconSpy, form };
    }

    it("shows the icons for a config saved before the setting existed", () => {
        expect(iconCalls({}).iconSpy).toHaveBeenCalledTimes(1);
    });

    it("shows the icons when the setting is on", () => {
        expect(iconCalls({ showFieldIcons: true }).iconSpy).toHaveBeenCalledTimes(1);
    });

    it("shows no icons when the setting is off, but still fills and lists the entries", () => {
        const { iconSpy, form } = iconCalls({ showFieldIcons: false });
        expect(iconSpy).not.toHaveBeenCalled();
        expect(form.password.value).toBe("pw-one");
        expect(messages().find(m => m && m.entries).entries.map((e: any) => e.uuid)).toEqual([
            "one"
        ]);
    });
});
