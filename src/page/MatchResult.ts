import { FilledField } from "./FilledField";
import { Entry } from "../common/model/Entry";
import { MatchedField } from "./MatchedField";

export class MatchResult {
    entries: Entry[][];
    submitTargets: HTMLElement[];
    usernameIndexArray: number[];
    passwordFieldsArray: MatchedField[][];
    otherFieldsArray: MatchedField[][];
    // Per form: a password-less login form (see passwordlessLogin.ts), which is never auto-submitted
    passwordlessLoginArray: boolean[];
    // Per form: a password-less form that is filled only in the fields an entry shares an id or name
    // with, and never auto-submitted (see fieldHints.ts)
    fieldHintFormArray: boolean[];
    currentPage: number;
    allMatchingLogins: any[];
    formRelevanceScores: number[];
    UUID: string;
    mustAutoFillForm: boolean;
    cannotAutoFillForm: boolean;
    mustAutoSubmitForm: boolean;
    cannotAutoSubmitForm: boolean;
    dbFileName: string;
    doc: Document;
    forms: HTMLFormElement[];
    formReadyForSubmit: boolean;
    autofillOnSuccess: boolean;
    autosubmitOnSuccess: boolean;
    notifyUserOnSuccess: boolean;
    wrappers: any[];
    requestCount: number;
    responseCount: number;
    requestIds: any[];
    mostRelevantFormIndex?: number;
    lastFilledOther: FilledField[];
    lastFilledPasswords: FilledField[];
}
