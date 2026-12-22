import { Action } from "./Action";
import { FrameState } from "./FrameState";
import { KeeNotification } from "./KeeNotification";
import { PasswordProfile } from "./model/PasswordProfile";
import type { SubmittedData } from "./SubmittedData";
import type { KeeState } from "../store/KeeState";
import { Entry } from "./model/Entry";
import { Mutation } from "../store/Mutation";
import type { InsertResult } from "./insertResult";
import type { FlowHint, SubmitStepInfo } from "./signInFlowTypes";

// Do not use classes on this interface unless they are simple data
// objects that can be represented in JSON. This interface is used
// by the browser cross-process communication layer which we have
// no control over and thus we can only avoid bugs by ensuring that
// this rule is followed. In cases where a class with additional
// functionality is required, manually new up each object as and
// when required or use static methods instead.

// What the password generator knows about the page field it was opened for (context menu item or
// keyboard command). Built by the page frame from its own DOM, passed on by the background.
export interface GeneratorTarget {
    // The field can take the generated password, so the generator offers Insert.
    canInsert: boolean;
    // The field's passwordrules attribute, when it has a usable one.
    passwordRules?: string;
}

export interface AddonMessage {
    frameState?: FrameState;
    isForegroundTab?: boolean;
    tabId?: number;
    frameId?: number;
    loadUrlUpgradeKee?: boolean;
    addNotification?: KeeNotification;
    removeNotification?: string;
    findMatches?: { uri?: string; uuid?: string; DBfilename?: string };
    findMatchesResult?: Entry[];
    entries?: Entry[];
    action?: Action;
    selectedEntryIndex?: number;
    passwordProfiles?: PasswordProfile[];
    generatedPassword?: string;
    passwordProfile?: string;
    // Page-supplied password rules (the field's passwordrules attribute), sent by the generator.
    passwordRules?: string;
    submittedData?: SubmittedData;
    // Sent when the user submitted the credentials Kee filled in. Never contains a password.
    filledLoginSubmitted?: { url: string; username?: string };
    loginEditor?: { uuid: string; DBfilename: string };
    loginsFound?: boolean;
    initialState?: KeeState;
    resetState?: KeeState;
    mutation?: Mutation;
    url?: string;
    copyToClipboard?: string;
    // Popup asks (action FindChangePasswordUrl, with url) and receives the answer here.
    changePasswordResult?: { changePasswordUrl: string | null };
    // Which field the generator is for: "contextMenu" (the right-clicked field) or "command" (the
    // focused field). Sent by the background to the page frame with QueryGeneratorTarget.
    insertFrom?: "contextMenu" | "command";
    // The page's answer to QueryGeneratorTarget.
    generatorTarget?: GeneratorTarget;
    // Sent to the popup with its initial state when it was opened to show the password generator.
    generatorLaunch?: GeneratorTarget;
    // Set when the popup was opened from a page field icon, and its matches were taken from that frame.
    matchesLaunch?: boolean;
    // Where the user clicked the Kee field icon, in screen coordinates. Sent with
    // Action.ShowMatchesInPopup so the floating popup can open next to the field. Untrusted: the
    // background validates it.
    anchor?: {
        screenX: number;
        screenY: number;
        screen?: { left: number; top: number; width: number; height: number };
    };
    // Sent to the popup with its initial state: the tab it acts on. The popup cannot work this out
    // itself when it is shown in a floating popup window (see floatingPopup.ts).
    targetTabId?: number;
    // Text for Action.FillContextTarget. Never logged.
    value?: string;
    // Answer to an insert: the page's result, or the background's result for the popup's generator.
    insertResult?: InsertResult;
    // Page asks which ids and names the entries matching its URL use. Only ids and names are
    // returned, never values or entry details.
    fieldHints?: { uri: string };
    // The background's answer: one flat, de-duplicated list of non-empty ids and names.
    fieldHintsResult?: { uri: string; names: string[] };
    // The page filled an entry into a form. manual is true when the user picked the entry. The
    // background only accepts entries it offered to that frame. Never contains a field value.
    entryFilled?: { url: string; uuid: string; dbFileName: string; manual: boolean };
    // Sent with submittedData or filledLoginSubmitted, to follow a sign-in across its steps.
    submitStep?: SubmitStepInfo;
    // Sent only with a frame's own findMatchesResult. Never part of KeeState or broadcast.
    flowHint?: FlowHint;
    // The popup's passkey removal (Action.RemovePasskey). mode "entry" moves a passkey-only entry to the
    // recycle bin. The credential id is the passkey's id from the entry's summary.
    removePasskey?: { entryUuid: string; dbFileName: string; credentialId: string; mode: "passkey" | "entry" };
    // The background's answer to removePasskey. code is a PASSKEY_* code on failure.
    removePasskeyResult?: { ok: boolean; code?: string };
    // The background's answer to TakePasskeyUpgradeNotice: the notice of the last automatic upgrade, or null (F4).
    passkeyUpgradeNotice?: { rpId: string; title: string; entryUuid: string; dbFileName: string; credentialId: string } | null;
    // Sent with Action.PasskeyOffer to the top frame only (F3). available is the only value that crosses to the page.
    passkeyOffer?: { available: boolean };
    // ShowMatchesInPopup from a click on the Kee icon of a field whose autocomplete has the webauthn token (F3).
    // Only such a click may open the passkey consent for a listening conditional request.
    webauthnField?: boolean;
}
