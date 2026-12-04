export type FlowEntryOrigin = "chosen" | "filled";
export type FlowUsernameOrigin = "typed" | "filled";
export type StepRole = "username" | "password" | "other";

// The id, name, type and autocomplete of the field a username was typed into. Never its value.
export interface LocatorSummary {
    id?: string;
    name?: string;
    type: string;
    autocomplete?: string[];
}

export interface FlowEntryRef {
    uuid: string;
    dbFileName: string;
}

// Sent to a page frame with its findMatchesResult. Plain JSON only.
export interface FlowHint {
    entry?: FlowEntryRef & { origin: FlowEntryOrigin };
    username?: string;
    expectedStep: number;
    priorAutoSubmits: { formSignature: string; at: number }[];
    autoSubmitLimitReached: boolean;
}

// What the page reports about a submitted form, alongside submittedData or filledLoginSubmitted.
// Never contains a field value.
export interface SubmitStepInfo {
    // See formSignatureOf in src/page/formsUtils.ts.
    formSignature: string;
    roles: StepRole[];
    // False when the submit came from an event that page script created, not from the user.
    trusted: boolean;
    // True when Kee itself submitted the form.
    autoSubmitted: boolean;
    // "filled" when the submitted username is the value Kee filled into that field.
    usernameOrigin?: FlowUsernameOrigin;
    usernameLocator?: LocatorSummary;
    // The entry Kee filled into this form, if any.
    filledEntry?: FlowEntryRef;
}
