import { FilledField } from "./FilledField";
import { FormUtils, formSignatureOf } from "./formsUtils";
import { FormSaving } from "./formSaving";
import { KeeFieldIcon } from "./keeFieldIcon";
import { MatchResult } from "./MatchResult";
import type { FindMatchesBehaviour } from "./findMatchesBehaviour";
import { KeeLogger, KeeLog } from "../common/Logger";
import { Action } from "../common/Action";
import { type AddonMessage } from "../common/AddonMessage";
import { Config } from "../common/config";
import { configManager } from "../common/ConfigManager";
import { MatchedField } from "./MatchedField";
import { Field } from "../common/model/Field";
import { KPRPC_FIELD_DEFAULT_NAME_AND_ID_EMPTY, serverAdvertises } from "../common/FeatureFlags";
import { Entry } from "../common/model/Entry";
import { httpsEntryOnHttpPage } from "../common/insecurePage";
import { isEditable, shouldDeferInvisibleAutofill } from "./visibility";
import {
    SHADOW_WALK_BUDGET_MS,
    controlsInShadowRoots,
    findOpenShadowRoots,
    isComposedAncestor,
    isHostedInForm,
    parentElementAcrossShadow
} from "./shadowDom";
import {
    isPasswordlessLoginForm,
    isUsernameAutocomplete,
    mayAutoSubmitForm
} from "./passwordlessLogin";
import punycode from "punycode/";
import NonReactiveStore from "../store/NonReactiveStore";
import { NOT_SUBMIT_WORDS, SUBMIT_WORDS } from "./loginFields";
import type { FlowHint } from "../common/signInFlowTypes";
import { formFieldsMatchingHints, isHintableField, locatorMatches } from "./fieldHints";
import { chooseEntryForFlow, type FlowChoice, type PageHeldUsername } from "./flowEntryChoice";

// Flattened once from the per-language lists in loginFields.ts.
const SUBMIT_WORD_LIST = [...new Set(Object.values(SUBMIT_WORDS).flat())];
const NOT_SUBMIT_WORD_LIST = [...new Set(Object.values(NOT_SUBMIT_WORDS).flat())];

// Names an input can carry to say it holds the account identifier, as a whole or as its last segment
const IDENTIFIER_INPUT_NAMES = [
    "user",
    "username",
    "login",
    "loginname",
    "email",
    "identifier",
    "account",
    "accountname"
];
const IDENTIFIER_AUTOCOMPLETE_TOKENS = ["username", "email"];

function isIdentifierLikeInput(el: HTMLInputElement): boolean {
    const autocompleteTokens = (el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/);
    if (autocompleteTokens.some(token => IDENTIFIER_AUTOCOMPLETE_TOKENS.includes(token))) {
        return true;
    }
    return [el.name, el.id].some(attr => {
        const name = (attr ?? "").toLowerCase();
        const segments = name.split(/[_.[\]-]/).filter(Boolean);
        if (segments.length === 0) return false;
        return (
            IDENTIFIER_INPUT_NAMES.includes(name) ||
            IDENTIFIER_INPUT_NAMES.includes(segments[segments.length - 1])
        );
    });
}

interface ScoreMatrix {
    score: number;
    formFieldIndex: number;
    dataFieldIndex: number;
}

class FillAndSubmitAction {
    fill: boolean;
    submit: boolean;
}

class SubmitCandidate {
    distance: number;
    element: HTMLElement;
    score: number;
}

class FieldMatchScoreConfig {
    punishWrongIDAndName: boolean;
}

class VisibleFieldCache {
    password: boolean[];
    other: boolean[];
}

export class FormFilling {
    private findLoginOp: any = {};
    private matchResult: MatchResult = new MatchResult();
    // From the background's record of this tab's sign-in, sent with the findMatches result.
    private flowHint?: FlowHint;
    private keeFieldIcon: KeeFieldIcon;

    // Should really make this private and call indirectly but I'm wary of all performance overheads wrt DOM mutation observers
    public formFinderTimer: number = null;

    // Set when an automatic fill was held back because the matched login form has no editable
    // login fields. A user interaction (click/focus) may reveal the form, so page.ts rescans then.
    public hiddenLoginPending = false;

    // Called with the open shadow roots found by each scan, so page.ts can watch them for new forms.
    public onShadowRootsScanned?: (roots: ShadowRoot[]) => void;

    // Asks the background for the field ids and names that entries matching this URL use. Set by
    // page.ts. Answers come back through fieldHintsResultHandler.
    public fieldHintsFinder?: (uri: string) => void;

    // The hint names received for each page URL. A URL with no entry has unknown hints.
    private fieldHintNamesByUri = new Map<string, Set<string>>();

    // Page URLs for which a hint request was sent. Each URL is asked about at most once until reset.
    private fieldHintsRequestedUris = new Set<string>();

    // The open shadow roots of the document as of the latest scan. Used to find submit buttons.
    private scanShadowRoots: ShadowRoot[] = [];

    private semanticWhitelistCache;
    private semanticBlacklistCache;

    // Form elements that Kee has written a value into on this document. Used to tell the page's own
    // values apart from values Kee put in earlier.
    private keeFilledElements = new WeakSet<HTMLElement>();

    constructor(
        private store: NonReactiveStore,
        private myPort: chrome.runtime.Port,
        private formUtils: FormUtils,
        private formSaving: FormSaving,
        private Logger: KeeLogger,
        private config: Config,
        private matchFinder: { (uri: string): void }
    ) {
        this.keeFieldIcon = new KeeFieldIcon(myPort, formUtils);
    }

    public executePrimaryAction() {
        if (
            this.matchResult.entries &&
            this.matchResult.entries.length > 0 &&
            this.matchResult.mostRelevantFormIndex != null &&
            this.matchResult.mostRelevantFormIndex >= 0
        ) {
            if (this.matchResult.entries[this.matchResult.mostRelevantFormIndex].length == 1) {
                this.fillAndSubmit(false, this.matchResult.mostRelevantFormIndex, 0);
            } else if (
                this.matchResult.entries[this.matchResult.mostRelevantFormIndex].length > 1
            ) {
                // Several entries match, so the user chooses one in the popup, as for a click on the field icon.
                this.myPort.postMessage({ action: Action.ShowMatchesInPopup } as AddonMessage);
            }
        }
    }

    // Requires KeePassRPC #101
    // private calculateLabelMatchScore(matchedField: MatchedField, dataField: Field) {
    //     if (!matchedField.field.name || !dataField.name) return 0;

    //     // We only persist a single "label" value, implicitly via the display name
    //     // field. Could change this in future with additional features added to the
    //     // KeePassRPC libraries.
    //     if (
    //         matchedField.field.locators[0].labels.some(
    //             matchedFieldLabel =>
    //                 matchedFieldLabel.toLowerCase() === dataField.name.toLowerCase()
    //         )
    //     ) {
    //         return 100;
    //     }

    //     const weakMatchLabels = [dataField.name.toLowerCase()];
    //     if (dataField.name !== dataField.locators[0].name) {
    //         weakMatchLabels.push(dataField.locators[0].name.toLowerCase());
    //     }

    //     if (
    //         matchedField.field.locators[0].labels.some(matchedFieldLabel => {
    //             weakMatchLabels.some(
    //                 dataLabel => matchedFieldLabel.toLowerCase().indexOf(dataLabel) >= 0
    //             );
    //         })
    //     ) {
    //         return 30;
    //     }
    //     return 0;
    // }

    private calculateFieldMatchScore(
        matchedField: MatchedField,
        dataField: Field,
        config: FieldMatchScoreConfig,
        isVisible?: boolean
    ) {
        const formField = matchedField.field;
        // Default score is 1 so that bad matches which are at least the correct type
        // have a chance of being selected if no good matches are found
        let score = 1;

        // Do not allow any match if field types are significantly mismatched (e.g. checkbox vs text field)
        if (formField.type !== dataField.type) return 0;

        // score += this.calculateLabelMatchScore(matchedField, dataField);

        // If field IDs match +++++
        if (
            formField.locators[0].id != null &&
            formField.locators[0].id != undefined &&
            formField.locators[0].id != "" &&
            formField.locators[0].id == dataField.locators[0].id
        ) {
            score += 50;
        } else if (config.punishWrongIDAndName && dataField.locators[0].id) {
            score -= 5;
        }

        // If field names match ++++
        // (We do not treat ID and NAME as mutually exclusive because some badly written
        // websites might have duplicate IDs but different names so this combined approach
        // might allow them to work correctly)
        if (
            formField.locators[0].name != null &&
            formField.locators[0].name != undefined &&
            formField.locators[0].name != "" &&
            formField.locators[0].name == dataField.locators[0].name
        ) {
            score += 40;
        } else if (config.punishWrongIDAndName && dataField.locators[0].name) {
            score -= 5;
        }

        // A DOM query stored with the field (KeePass's custom matcher query) is an explicit hint
        // that this element is the one meant. 60 is above an id match (50) and below id and name
        // together (90). An invalid selector must not break matching, so it is ignored (T2.2).
        const query = dataField.locators[0].query;
        if (query) {
            try {
                if (matchedField.DOMelement?.matches(query)) score += 60;
            } catch {
                // Invalid selector: no score for this hint.
            }
        }

        // Radio buttons have their values set by the website and hence can provide
        // a useful cue when both id and name matching fails
        if (
            formField.locators[0].type === "radio" &&
            formField.value != null &&
            formField.value != undefined &&
            formField.value != "" &&
            formField.value == dataField.value
        ) {
            score += 30;
        }

        if (
            isVisible === undefined &&
            this.formUtils.isDOMElementVisible(matchedField.DOMelement)
        ) {
            isVisible = true;
        }

        score += isVisible ? 35 : 0;

        return score;
    }

    private fillMatchedFields(
        fieldScoreMatrix: ScoreMatrix[],
        dataFields: Field[],
        formFields: MatchedField[],
        automated: boolean,
        usernameFormFieldIndex?: number
    ) {
        // We want to make sure each data field is matched to only one form field but we
        // don't know which field will be the best match and we don't want to ignore
        // less accurate matches just because they happen to appear later.

        // We have a matrix of objects representing each possible combination of data field
        // and form field and the score for that match.
        // We choose what to fill by sorting that list by score.
        // After filling a field we remove all objects from the list which are for the
        // data field we just filled in and the form field we filled in.

        // This means we always fill each form field only once, with the best match
        // selected from all data fields that haven't already been selected for another form field

        // The above algorithm could maybe be tweaked slightly in order to auto-fill
        // a "change password" form if we ever manage to make that automated

        // (score is reduced by one for each position we find in the form - this gives
        // a slight priority to fields at the top of a form which can be useful occasionally)

        fieldScoreMatrix.sort(function (a, b) {
            return b.score - a.score;
        });

        // Remember what we've filled in so we can make more accurate decisions when
        // the form is submitted later. We resist the urge the index by element ID or
        // the DOMelement itself because some websites do not specify an ID and some
        // may remove the DOMelement before we submit the form (sometimes under user
        // direction but occasionally automatically too)
        const filledFields: FilledField[] = [];

        // Keep filling in fields until we find no more with a positive score
        while (fieldScoreMatrix.length > 0 && fieldScoreMatrix[0].score > 0) {
            const ffi = fieldScoreMatrix[0].formFieldIndex;
            const dfi = fieldScoreMatrix[0].dataFieldIndex;
            const formField = formFields[ffi];
            const dataField = dataFields[dfi];
            const domElement = formField.DOMelement;

            const currentValue = this.getFormFieldCurrentValue(
                domElement,
                formField.field.locators[0].type
            );

            // A username the page already holds is never replaced by another account's. A hidden or
            // read-only one is left alone entirely. A visible one holding this entry's username is
            // left alone so that no events fire for a value that is already there.
            const isPageHeld =
                automated &&
                this.isPageHeldIdentifier(formField, currentValue, ffi === usernameFormFieldIndex);
            const heldAndNotEditable = isPageHeld && !isEditable(domElement);
            const heldWithSameValue =
                isPageHeld &&
                !heldAndNotEditable &&
                currentValue.trim().toLowerCase() === (dataField.value ?? "").trim().toLowerCase();

            if (heldAndNotEditable) {
                this.Logger.info(
                    "Not filling a hidden or read-only identifier the page already holds"
                );
            } else if (heldWithSameValue) {
                this.Logger.info(
                    "Not filling an identifier the page already holds with the same value"
                );
            } else if (
                automated &&
                currentValue &&
                currentValue !== (domElement as any).keeInitialDetectedValue
            ) {
                this.Logger.info(
                    "Not filling field because it's not empty and was edited by user since last load/fill"
                );
            } else if (
                automated &&
                currentValue &&
                !configManager.current.autoFillFieldsWithExistingValue
            ) {
                this.Logger.info(
                    "Not filling field because it's not empty and user preference is to prevent automatic fill"
                );
            } else {
                this.Logger.info(
                    "We will populate field " + ffi + " (id:" + formField.field.locators[0].id + ")"
                );
                this.fillASingleField(
                    domElement,
                    formField.field.locators[0].type,
                    dataField.value
                );
            }

            if (!heldAndNotEditable) {
                filledFields.push({
                    id: formField.field.locators[0].id,
                    DOMelement: domElement,
                    name: formField.field.locators[0].name,
                    // A kept value may differ from the entry's in case or spacing. Recording what is
                    // in the field stops the submit looking like a user edit.
                    value: heldWithSameValue ? currentValue : dataField.value
                });
            }

            fieldScoreMatrix = fieldScoreMatrix.filter(function (element) {
                return element.dataFieldIndex != dfi && element.formFieldIndex != ffi;
            });

            fieldScoreMatrix.sort(function (a, b) {
                return b.score - a.score;
            });
        }
        return filledFields;
    }

    // True if the form field holds a value that Kee did not put there: a non-empty username field of
    // the form, or a field marked as a username or email address by the page, that Kee has not filled.
    private isPageHeldIdentifier(
        formField: MatchedField,
        currentValue: string,
        isUsernameField: boolean
    ): boolean {
        if (!currentValue || !currentValue.trim()) return false;
        if (this.keeFilledElements.has(formField.DOMelement)) return false;
        if (isUsernameField) return true;
        const autocompleteValues = formField.field.locators[0].autocompleteValues;
        return (
            isUsernameAutocomplete(autocompleteValues) ||
            (autocompleteValues ?? []).some(value => value.trim().split(/\s+/).includes("email"))
        );
    }

    // The username the page itself holds in this form, for choosing an entry. Only used when a flow
    // hint is present or the field is hidden or read-only: a visible editable value with no flow may
    // be junk the site prefilled, so it does not influence the choice. A hidden identifier is only a
    // positive signal (see hiddenIdentifierValue).
    private pageHeldUsername(
        form: HTMLFormElement,
        otherFields: MatchedField[],
        usernameIndex: number
    ): PageHeldUsername | undefined {
        for (let i = 0; i < (otherFields ?? []).length; i++) {
            const formField = otherFields[i];
            const domElement = formField.DOMelement;
            const currentValue = this.getFormFieldCurrentValue(
                domElement,
                formField.field.locators[0].type
            );
            if (!this.isPageHeldIdentifier(formField, currentValue, i === usernameIndex)) continue;
            if (this.flowHint || !isEditable(domElement)) {
                return { value: currentValue, positiveOnly: false };
            }
        }
        return this.hiddenIdentifierValue(form);
    }

    // An identifier in an input Kee does not scan: a hidden input, or a text or email input that is not
    // visible. Only a value that looks like a username is used, and it is never logged.
    private hiddenIdentifierValue(
        form: HTMLFormElement | { elements?: ArrayLike<Element> } | undefined
    ): PageHeldUsername | undefined {
        if (!form) return undefined;
        const elements = Array.from((form as { elements?: ArrayLike<Element> }).elements ?? []);
        for (const el of elements) {
            if (!(el instanceof HTMLInputElement)) continue;
            if (this.keeFilledElements.has(el)) continue;
            const hidden = el.type === "hidden";
            const invisibleText =
                (el.type === "text" || el.type === "email") &&
                !this.formUtils.isDOMElementVisible(el);
            if (!hidden && !invisibleText) continue;
            const value = el.value;
            if (!value.trim() || value.length > 254 || /\s/.test(value)) continue;
            if (!isIdentifierLikeInput(el)) continue;
            return { value, positiveOnly: true };
        }
        return undefined;
    }

    private getFormFieldCurrentValue(
        domElement: HTMLInputElement | HTMLSelectElement,
        fieldType: string
    ) {
        let currentValue = domElement.value;
        if (domElement instanceof HTMLInputElement && fieldType === "checkbox") {
            if (domElement.checked) {
                currentValue = "KEEFOX_CHECKED_FLAG_TRUE";
            } else {
                currentValue = "KEEFOX_CHECKED_FLAG_FALSE";
            }
        }
        return currentValue;
    }

    private fillASingleField(
        domElement: HTMLInputElement | HTMLSelectElement,
        fieldType: string,
        value: string
    ) {
        if (fieldType == "select-one") {
            domElement.value = value;
        } else if (domElement instanceof HTMLInputElement && fieldType == "checkbox") {
            if (value == "KEEFOX_CHECKED_FLAG_TRUE") domElement.checked = true;
            else domElement.checked = false;
        } else if (domElement instanceof HTMLInputElement && fieldType == "radio") {
            domElement.checked = true;
        } else {
            domElement.value = value;
        }

        // A JS property, not a data- attribute: properties set by this content script live in
        // its isolated world, whereas attributes are in the DOM shared with the page. The value
        // is often a username or password, so an attribute would expose it to page scripts (and
        // anything that serialises the DOM) and would trigger the page's MutationObservers.
        (domElement as any).keeInitialDetectedValue = value;
        this.keeFilledElements.add(domElement);

        // composed: frameworks inside a shadow root see the event as the page would, and so does
        // a listener on the shadow host.
        domElement.dispatchEvent(
            new UIEvent("input", {
                view: window,
                bubbles: true,
                composed: true,
                cancelable: true
            })
        );
        domElement.dispatchEvent(
            new UIEvent("change", {
                view: window,
                bubbles: true,
                composed: true,
                cancelable: true
            })
        );
    }

    private fillManyFormFields(
        formFields: MatchedField[],
        dataFields: Field[],
        scoreConfig: FieldMatchScoreConfig,
        automated: boolean,
        // Field hint forms only fill fields that share an id or name with the data field
        requireLocatorMatch = false,
        // Index into formFields of the form's username field, if it has one
        usernameFormFieldIndex?: number
    ) {
        this.Logger.debug("_fillManyFormFields started");

        if (
            formFields == null ||
            formFields == undefined ||
            dataFields == null ||
            dataFields == undefined
        ) {
            return;
        }

        this.Logger.debug("We've received the data we need");

        // we try to fill every form field. We try to match by id first and then name before just guessing.
        // Generally we'll only fill if the matched field is of the same type as the form field but
        // we are flexible RE text and username fields because that's an artificial difference
        // for the sake of the Kee password management software. However, usernames will be chosen above
        // text fields if all else is equal
        const fieldScoreMatrix = [];

        for (let i = 0; i < formFields.length; i++) {
            for (let j = 0; j < dataFields.length; j++) {
                const score =
                    requireLocatorMatch && !locatorMatches(formFields[i].field, dataFields[j])
                        ? 0
                        : this.calculateFieldMatchScore(formFields[i], dataFields[j], scoreConfig);
                this.Logger.debug(
                    "Suitability of putting data field " +
                        j +
                        " into form field " +
                        i +
                        " (id: " +
                        formFields[i].field.locators[0].id +
                        ") is " +
                        score
                );
                fieldScoreMatrix.push({
                    score: score,
                    dataFieldIndex: j,
                    formFieldIndex: i
                });
            }
        }

        return this.fillMatchedFields(
            fieldScoreMatrix,
            dataFields,
            formFields,
            automated,
            usernameFormFieldIndex
        );
    }

    private initMatchResult(behaviour: FindMatchesBehaviour) {
        this.matchResult.UUID = "";
        this.matchResult.entries = [];
        this.matchResult.mostRelevantFormIndex = null;

        this.matchResult.mustAutoFillForm = false;
        this.matchResult.cannotAutoFillForm = false;
        this.matchResult.mustAutoSubmitForm = false;
        this.matchResult.cannotAutoSubmitForm = false;

        if (behaviour.UUID != undefined && behaviour.UUID != null && behaviour.UUID != "") {
            // Keep a record of the specific entry we are going to search for (we delete
            // the tabstate below and re-create it during form fill)
            this.matchResult.UUID = behaviour.UUID;
            this.matchResult.dbFileName = behaviour.dbFileName;

            // we want to fill the form with this data
            this.matchResult.mustAutoFillForm = true;

            if (behaviour.mustAutoSubmitForm) this.matchResult.mustAutoSubmitForm = true;
        }

        this.matchResult.doc = window.document;

        this.matchResult.formReadyForSubmit = false; // tracks whether we actually auto-fill on this page
        this.matchResult.autofillOnSuccess = behaviour.autofillOnSuccess;
        this.matchResult.autosubmitOnSuccess = behaviour.autosubmitOnSuccess;
        this.matchResult.notifyUserOnSuccess = behaviour.notifyUserOnSuccess;
        this.matchResult.wrappers = [];
        this.matchResult.allMatchingLogins = [];
        this.matchResult.formRelevanceScores = [];
        this.matchResult.submitTargets = [];
        this.matchResult.usernameIndexArray = [];
        this.matchResult.passwordFieldsArray = [];
        this.matchResult.otherFieldsArray = [];
        this.matchResult.passwordlessLoginArray = [];
        this.matchResult.fieldHintFormArray = [];
        this.matchResult.requestCount = 0;
        this.matchResult.responseCount = 0;
        this.matchResult.requestIds = []; // the JSONRPC request Ids that reference this matchResult object (to allow deletion after async callback processing)
    }

    /* Expects this data object:
    {
        autofillOnSuccess: true, // This won't override other configuration options if true but if false it will.
        autosubmitOnSuccess: true, // This won't override other configuration options if true but if false it will.
        notifyUserOnSuccess: true, // e.g. used when periodic form polling finds a form after the page has loaded.
        ... others
    }
    */
    public findMatchesInThisFrame(behaviour: FindMatchesBehaviour = {}) {
        this.semanticWhitelistCache = {};
        this.semanticBlacklistCache = {};

        // Whether or not this was invoked as a result of a DOM mutation, we won't need the timer to fire anymore
        if (this.formFinderTimer !== null) {
            clearTimeout(this.formFinderTimer);
            this.formFinderTimer = null;
        }

        // Re-set below by fillAndSubmit only if this scan again finds a hidden login form to hold back
        this.hiddenLoginPending = false;
        this.formUtils.clearVisibilityCache();

        if (window.document.forms.length > 50) {
            this.Logger.debug(
                "Too many forms on this page. Assuming it is not a login page" +
                    " and avoiding looking for login forms in order to avoid performance impact."
            );
        }

        // Can't append to a HTMLCollection but all we really use it for is iteration
        // and length so converting to an array sometimes will cause no issues
        let forms = new Array<HTMLFormElement>();
        for (let i = 0; i < window.document.forms.length; i++) {
            forms.push(window.document.forms.item(i));
        }

        // One walk of the document per scan, shared by the orphaned fields and every form below.
        const shadow = findOpenShadowRoots(window.document);
        if (shadow.truncated) {
            this.Logger.warn(
                `Stopped looking for shadow roots after ${SHADOW_WALK_BUDGET_MS} ms; ` +
                    `found ${shadow.roots.length} so far.`
            );
        }
        this.scanShadowRoots = shadow.roots;
        this.onShadowRootsScanned?.(shadow.roots);

        // Forcing a scan for orphaned fields on all pages. May need to change
        // this if real world performance is too slow.
        const pseudoForm = this.scanForOrphanedFields(window.document, shadow.roots);
        if (pseudoForm) {
            forms = Array.prototype.slice.call(forms);
            forms.push(pseudoForm);
        }

        if (!forms || forms.length == 0) {
            this.Logger.info("No forms found on this page.");
            return;
        }

        const url = new URL(window.document.URL);
        url.hostname = punycode.toUnicode(url.hostname);

        this.Logger.info(
            "Finding matches in a document. readyState: " + window.document.readyState
        );

        this.initMatchResult(behaviour);
        this.matchResult.forms = forms;

        const conf = configManager.siteConfigFor(url.href);

        this.Logger.debug("findMatches processing " + forms.length + " forms");

        let searchSentToKeePass = false;
        let wantFieldHints = false;

        // For every form, including any pseudo forms we created earlier
        for (let i = 0; i < forms.length; i++) {
            const form = forms[i];
            this.matchResult.entries[i] = [];

            // the overall relevance of this form is the maximum of it's
            // matching entries (so we fill the most relevant form)
            this.matchResult.formRelevanceScores[i] = 0;

            this.Logger.debug("about to get form fields");
            let scanResult: {
                otherFields: MatchedField[];
                actualUsernameIndex?: number;
                pwFields?: MatchedField[];
            };
            try {
                scanResult = this.formUtils.getFormFields(form, false, 50, shadow.roots);
            } catch (e) {
                this.Logger.debug("Lost interest in this form after finding too many fields" + e);
                continue;
            }
            const usernameIndex = scanResult.actualUsernameIndex;
            const passwordFields = scanResult.pwFields;
            const otherFields = scanResult.otherFields;

            // We want to fill in this form if we find a password field but first
            // we check whether any whitelist or blacklist entries must override that behaviour
            const interestingForm: boolean = configManager.isFormInteresting(
                form,
                conf,
                otherFields.map(f => f.field)
            );

            if (interestingForm === false) {
                this.Logger.debug(
                    "Lost interest in this form after inspecting field names and IDs"
                );
                continue;
            }

            const noPasswordField =
                passwordFields == null || passwordFields.length <= 0 || passwordFields[0] == null;
            const noOtherField =
                usernameIndex < 0 ||
                otherFields == null ||
                otherFields.length <= 0 ||
                otherFields[usernameIndex] == null;

            // A form with no password field is still a login form when one of its fields is marked
            // autocomplete=username (the first page of a two-step login). Such a form can have no
            // usable username index, so it is not subject to the noOtherField rule.
            const passwordlessLogin = isPasswordlessLoginForm(
                !noPasswordField,
                otherFields.map(f => f?.field?.locators[0]?.autocompleteValues)
            );
            // Such a form is kept when an entry for this URL knows one of its fields by id or name
            // (a field hint form). Only those fields are filled, and it is never auto-submitted.
            let hintedFields: MatchedField[] = [];
            if (
                noPasswordField &&
                !passwordlessLogin &&
                (noOtherField || interestingForm !== true)
            ) {
                const hintNames = this.fieldHintNamesFor(url.href);
                hintedFields = hintNames ? formFieldsMatchingHints(otherFields, hintNames) : [];
                if (hintedFields.length === 0) {
                    if (hintNames === null && otherFields.some(isHintableField)) {
                        wantFieldHints = true;
                    }
                    this.Logger.debug(
                        "No password field found in this form and either there are no other" +
                            " fields or no whitelisted text field or form element"
                    );
                    continue;
                }
                this.Logger.debug("Keeping a form because an entry knows one of its fields");
            }
            const fieldHintForm = hintedFields.length > 0;

            let submitTargetNeighbour: HTMLElement;
            if (fieldHintForm) {
                submitTargetNeighbour = hintedFields[0].DOMelement;
            } else if (noPasswordField) {
                const usernameAutocompleteField = otherFields.find(f =>
                    isUsernameAutocomplete(f?.field?.locators[0]?.autocompleteValues)
                );
                submitTargetNeighbour = (
                    otherFields[usernameIndex] ?? usernameAutocompleteField
                ).DOMelement;
            } else {
                submitTargetNeighbour = passwordFields[0].DOMelement;
            }

            // Enter in any of these fields counts as a submit attempt. This is what catches sign-in
            // on pseudo forms, which never fire a submit event.
            const enterFields: HTMLElement[] = [
                ...(passwordFields ?? []).map(f => f.DOMelement),
                usernameIndex >= 0 ? otherFields[usernameIndex]?.DOMelement : null,
                submitTargetNeighbour
            ];
            this.attachSubmitHandlers(form, submitTargetNeighbour, i, enterFields);

            this.matchResult.usernameIndexArray[i] = usernameIndex;
            this.matchResult.passwordFieldsArray[i] = passwordFields;
            this.matchResult.otherFieldsArray[i] = otherFields;
            this.matchResult.passwordlessLoginArray[i] = passwordlessLogin;
            this.matchResult.fieldHintFormArray[i] = fieldHintForm;
            this.matchResult.submitTargets[i] = submitTargetNeighbour;

            // The entries returned from KeePass for every form will be identical (based on tab/frame URL)
            if (!searchSentToKeePass) {
                this.findLoginOp.forms = forms;
                this.findLoginOp.formIndexes = [i];
                this.findLoginOp.wrappedBy = this.matchResult;
                this.matchResult.wrappers[i] = this.findLoginOp;
                this.matchResult.requestCount++;

                // Search for matching entries for the relevant URL. This request is asynchronous.
                this.matchFinder(url.href);
                searchSentToKeePass = true;
            } else {
                this.Logger.debug("form[" + i + "]: reusing entries from last form.");
                this.findLoginOp.formIndexes.push(i);
            }
        } // end of form for loop

        if (
            wantFieldHints &&
            this.fieldHintsFinder &&
            !this.fieldHintsRequestedUris.has(url.href) &&
            this.store.state.KeePassDatabases.length > 0
        ) {
            this.fieldHintsRequestedUris.add(url.href);
            this.fieldHintsFinder(url.href);
        }
    }

    // The hint names for this URL, or null when they are not known yet.
    private fieldHintNamesFor(uri: string): Set<string> | null {
        return this.fieldHintNamesByUri.get(uri) ?? null;
    }

    // The background's answer to a hint request. A non-empty answer rescans the page so that the
    // form is kept. A rescan with known hints never asks again.
    public fieldHintsResultHandler(result: { uri: string; names: string[] }) {
        if (!result || !this.fieldHintsRequestedUris.has(result.uri)) return;
        if (this.fieldHintNamesByUri.has(result.uri)) return;

        const names = new Set(
            (result.names ?? []).filter(n => typeof n === "string" && n !== "")
        );
        this.fieldHintNamesByUri.set(result.uri, names);
        if (names.size > 0) this.findMatchesInThisFrame();
    }

    // Forget all field hints, for example when the list of open databases changes.
    public resetFieldHints() {
        this.fieldHintNamesByUri.clear();
        this.fieldHintsRequestedUris.clear();
    }

    // It's OK for this to take a few seconds - humans can't type that fast.
    // By making this async we allow the search for entries to begin earlier
    // and reduce perceived impact on page load time
    private async attachSubmitHandlers(
        form: HTMLFormElement,
        submitTargetNeighbour: HTMLElement,
        formNumber: number,
        enterFields: HTMLElement[]
    ) {
        try {
            await Promise.resolve();
            this.formUtils.clearVisibilityCache();
            const start = performance.now();
            const submitTarget = this.findSubmitButton(form, submitTargetNeighbour);
            this.formSaving.addSubmitHandler(submitTarget, form, enterFields);
            KeeLog.info(
                "Submit handlers attached asynchronously to form " +
                    formNumber +
                    " in " +
                    (performance.now() - start) +
                    "ms"
            );
        } catch (e) {
            KeeLog.warn("Exception while adding submit handler. Message: " + e.message);
        }
    }

    private scanForOrphanedFields(doc: Document, shadowRoots: ShadowRoot[]) {
        const t = new Date().getTime();
        const orphanedFields = [];
        let pseudoForm = null;

        // much faster than querySelectorAll
        const items = doc.getElementsByTagName("input");
        for (const tag of items) {
            if (!tag.form) orphanedFields.push(tag);
        }

        // Controls in open shadow roots are not in document.forms or in any light-DOM form's
        // elements. Those hosted in a real form are that form's; the rest are orphans.
        for (const control of controlsInShadowRoots(shadowRoots)) {
            if (!isHostedInForm(control)) orphanedFields.push(control);
        }

        if (orphanedFields.length > 0) {
            pseudoForm = {
                elements: orphanedFields,
                id: "Kee-pseudo-form",
                name: "Kee-pseudo-form",
                ownerDocument: doc,
                getElementsByTagName: function () {
                    return this.elements;
                }, // Only use is for listing input elements
                querySelectorAll: function () {
                    return [];
                }, // Only use is for listing button elements
                submit: function () {
                    return;
                }, // Not possible to submit a pseudo form unless a button with custom JS has already been found
                offsetParent: true, // This tricks element visibility checks into treating this as visible to the user
                addEventListener: function () {
                    return;
                }, // Pseudo forms never fire submit; FormSaving listens to the submit button and Enter instead
                removeEventListener: function () {
                    return;
                }
            };
        }

        const tn = new Date().getTime();
        this.Logger.debug("scanForOrphanedFields took: " + (tn - t));

        return pseudoForm;
    }

    public findLoginsResultHandler(entries: Entry[], hint?: FlowHint) {
        if (!entries) return;
        // The hint comes from the background's record of this tab's sign-in. Nothing uses it yet.
        this.flowHint = hint;
        this.formUtils.clearVisibilityCache();
        const validEntries = entries.filter(
            e => Entry.getUsernameField(e) || Entry.getPasswordField(e)
        );

        this.matchResult = this.getRelevanceOfLoginMatchesAgainstAllForms(
            validEntries,
            this.findLoginOp,
            this.matchResult
        );

        this.fillAndSubmit(true);
    }

    // Scores an entry against one form. A single-step entry is scored as a whole. A multi-step entry
    // is also scored for each numbered step group, and the best candidate wins. Scores within a
    // small tolerance count as ties. Then the step expected by the sign-in flow wins, then the whole
    // entry, then the lowest step.
    private scoreEntryForForm(
        entry: Entry,
        passwordFields: MatchedField[],
        otherFields: MatchedField[],
        formVisible: boolean,
        scoreConfig: FieldMatchScoreConfig,
        visibleFieldCache: VisibleFieldCache
    ): { score: number; lowFieldMatchRatio: boolean; matchedStep?: number | "all" } {
        const scoreCandidate = (candidate: Entry) =>
            this.calculateRelevanceScore(
                candidate,
                passwordFields,
                otherFields,
                formVisible,
                scoreConfig,
                visibleFieldCache
            );

        if (!Entry.isMultiStep(entry)) {
            return { ...scoreCandidate(entry), matchedStep: undefined };
        }

        const candidates: {
            score: number;
            lowFieldMatchRatio: boolean;
            matchedStep: number | "all";
        }[] = [{ matchedStep: "all", ...scoreCandidate(entry) }];
        for (const group of Entry.stepGroups(entry)) {
            if (group.step === "unassigned") continue;
            const fields = Entry.fieldsForStep(entry, group.step);
            candidates.push({
                matchedStep: group.step,
                ...scoreCandidate({ ...entry, fields } as Entry)
            });
        }

        const expectedStep = this.flowHint?.expectedStep;
        const tieRank = (c: { matchedStep: number | "all" }) =>
            c.matchedStep === expectedStep ? 0 : c.matchedStep === "all" ? 1 : 2;
        candidates.sort((a, b) => {
            if (Math.abs(a.score - b.score) >= 1e-9) return b.score - a.score;
            if (tieRank(a) !== tieRank(b)) return tieRank(a) - tieRank(b);
            if (typeof a.matchedStep === "number" && typeof b.matchedStep === "number") {
                return a.matchedStep - b.matchedStep;
            }
            return 0;
        });

        const best = candidates[0];
        this.Logger.debug(
            "Best match for a multi-step entry is " +
                (best.matchedStep === "all" ? "the whole entry" : "step " + best.matchedStep)
        );
        return best;
    }

    getRelevanceOfLoginMatchesAgainstAllForms(
        entries: Entry[],
        findLoginOp,
        matchResult: MatchResult
    ) {
        const crString = JSON.stringify(entries);
        let firstMatchProcessed = false;

        for (let i = 0; i < findLoginOp.forms.length; i++) {
            // Skip any form that we don't want to match against this set of entries
            if (findLoginOp.formIndexes.indexOf(i) == -1) continue;

            // if there is more than one form, we have to work with clones of the entry so
            // that we can manipulate the relevancy scores, etc. independently for each
            // form and entry combination. We could be more efficient for the common case of 1 form
            // by avoiding the clone then but keeping the same behaviour gives us a higher chance
            // of noticing bugs.
            matchResult.entries[i] = JSON.parse(crString); //TODO:5: faster clone? https://developer.mozilla.org/en-US/docs/Web/Guide/API/DOM/The_structured_clone_algorithm ?

            // Nothing to do if we have no matching entries available.
            if (matchResult.entries[i].length == 0) continue;

            this.Logger.info("match found!");

            const formVisible = this.formUtils.isDOMElementVisible(matchResult.submitTargets[i]);
            this.Logger.debug("formVisible: " + formVisible);

            const visibleFieldCache = {
                other: matchResult.otherFieldsArray[i].map(f =>
                    this.formUtils.isDOMElementVisible(f.DOMelement)
                ),
                password: matchResult.passwordFieldsArray[i].map(f =>
                    this.formUtils.isDOMElementVisible(f.DOMelement)
                )
            };

            // determine the relevance of each entry to this form
            // we could skip this when autofilling based on uuid but we would have to check for
            // matches first or else we risk no match and no alternative matching entries on the mainUI
            // and we also now consider the totality of possible matches against a field in order
            // to limit which fields we shove a Kee icon into.
            for (let v = 0; v < matchResult.entries[i].length; v++) {
                const features = this.store.state.KeePassDatabases.find(
                    db => db.fileName === matchResult.entries[i][v].database.fileName
                ).sessionFeatures;
                const fieldMatchScoreConfig: FieldMatchScoreConfig = {
                    punishWrongIDAndName:
                        serverAdvertises(features, KPRPC_FIELD_DEFAULT_NAME_AND_ID_EMPTY)
                };
                const best = this.scoreEntryForForm(
                    matchResult.entries[i][v],
                    matchResult.passwordFieldsArray[i],
                    matchResult.otherFieldsArray[i],
                    formVisible,
                    fieldMatchScoreConfig,
                    visibleFieldCache
                );

                // choosing best form should not be affected by lowFieldMatchRatio entry score
                // but when we come to fill the form we can force ourselves into a no-auto-fill behaviour.
                matchResult.entries[i][v].relevanceScore = best.score;
                matchResult.entries[i][v].lowFieldMatchRatio = best.lowFieldMatchRatio;
                matchResult.entries[i][v].matchedStep = best.matchedStep;

                // also set the form index and entry index on the internal entry object so
                // it will persist when later passed to the UI and we can ultimately
                // find the same entry object when processing a matched entry
                matchResult.entries[i][v].formIndex = i;
                matchResult.entries[i][v].entryIndex = v;

                // Remember the best form for each entry
                if (
                    !firstMatchProcessed ||
                    matchResult.entries[i][v].relevanceScore >
                        matchResult.allMatchingLogins[v].relevanceScore
                ) {
                    this.Logger.debug(
                        "Higher relevance score found for entry " +
                            v +
                            " with formIndex " +
                            matchResult.entries[i][v].formIndex +
                            " (" +
                            findLoginOp.forms[i].id +
                            ")"
                    );
                    matchResult.allMatchingLogins[v] = matchResult.entries[i][v];
                }
            }
            firstMatchProcessed = true;

            // Find the best entry for this form
            matchResult.entries[i].forEach(function (c) {
                if (c.relevanceScore > matchResult.formRelevanceScores[i]) {
                    matchResult.formRelevanceScores[i] = c.relevanceScore;
                }
            });

            this.Logger.debug(
                "Relevance of form " +
                    i +
                    " (" +
                    findLoginOp.forms[i].id +
                    ") is " +
                    matchResult.formRelevanceScores[i]
            );
        }
        return matchResult;
    }

    // Whether the password fields, the username field and any autocomplete=username field of the
    // chosen form are editable by the user
    private editableLoginFields(
        passwordFields: MatchedField[],
        otherFields: MatchedField[],
        usernameIndex: number
    ): boolean[] {
        return [
            ...(passwordFields ?? []).map(f => f?.DOMelement),
            otherFields[usernameIndex]?.DOMelement,
            ...otherFields
                .filter(f => isUsernameAutocomplete(f?.field?.locators[0]?.autocompleteValues))
                .map(f => f.DOMelement)
        ]
            .filter(el => el != null)
            .map(el => isEditable(el));
    }

    getMostRelevantForm(formIndex?: number) {
        const findMatchesResult = this.matchResult;

        // There may be no results for this frame (e.g. no forms found, search failed, etc.)
        if (!findMatchesResult) {
            return {
                bestFormIndex: 0,
                bestRelevanceScore: 0,
                bestFindMatchesResult: undefined
            };
        }

        let mostRelevantFormIndex = 0;

        if (formIndex >= 0) mostRelevantFormIndex = formIndex;
        else {
            findMatchesResult.formRelevanceScores.forEach((c, index) => {
                this.Logger.debug("Relevance of form is " + c);
                if (c > findMatchesResult.formRelevanceScores[mostRelevantFormIndex]) {
                    mostRelevantFormIndex = index;
                }
            });
        }

        this.Logger.debug("The most relevant form is #" + mostRelevantFormIndex);
        return {
            bestFormIndex: mostRelevantFormIndex,
            bestRelevanceScore: findMatchesResult.formRelevanceScores[mostRelevantFormIndex],
            bestFindMatchesResult: findMatchesResult
        };
    }

    // automated could be on page load or resulting from other non-user-interaction.
    // It's possible to fill and submit a entry with a specific uuid but
    // that process is now centered on the findMatches function. This function just
    // takes the results of that (which may include a specific entry to fill and submit to a specific form)
    fillAndSubmit(automated: boolean, formIndex?: number, entryIndex?: number) {
        this.Logger.debug(
            "fillAndSubmit started. automated: " +
                automated +
                ", formIndex: " +
                formIndex +
                ", entryIndex: " +
                entryIndex
        );

        const matchResult = this.matchResult;
        let submitTargetNeighbour;

        // Give up if we have no results for this frame (i.e. there were no forms to fill)
        if (!matchResult) return;

        // Manual fills can happen long after the last scan, so visibility must be re-evaluated
        this.formUtils.clearVisibilityCache();

        // We do some things differently if we're being manually asked to fill and
        // submit a specific matched entry
        const isMatchedLoginRequest =
            !automated &&
            ((matchResult.mostRelevantFormIndex !== null &&
                matchResult.mostRelevantFormIndex >= 0) ||
                typeof formIndex != "undefined") &&
            typeof entryIndex != "undefined";

        if (!isMatchedLoginRequest) {
            matchResult.mostRelevantFormIndex = this.getMostRelevantForm().bestFormIndex;
        }

        // Supplied formID overrides any that we just automatically calculated above
        if (formIndex !== null && formIndex >= 0) matchResult.mostRelevantFormIndex = formIndex;

        // from now on we concentrate on just the most relevant form and the fields we found earlier
        const form = matchResult.forms[matchResult.mostRelevantFormIndex];
        const passwordFields = matchResult.passwordFieldsArray[matchResult.mostRelevantFormIndex];
        const otherFields = matchResult.otherFieldsArray[matchResult.mostRelevantFormIndex];
        const passwordlessLogin =
            matchResult.passwordlessLoginArray[matchResult.mostRelevantFormIndex] === true;
        const fieldHintForm =
            matchResult.fieldHintFormArray?.[matchResult.mostRelevantFormIndex] === true;

        const orderedEntries = this.sortMatchedEntries(
            matchResult.entries[matchResult.mostRelevantFormIndex]
        );
        const orderedEntriesWithPreference = this.flagUserPreferredEntry(orderedEntries);

        // The sign-in flow only applies to automatic fills that have not already been launched with a
        // specific entry. Its choice also sets the order the entries are shown in.
        const flowChoice: FlowChoice =
            automated && !matchResult.UUID && orderedEntriesWithPreference.length > 0
                ? chooseEntryForFlow(
                      orderedEntriesWithPreference,
                      this.flowHint,
                      this.pageHeldUsername(
                          form,
                          otherFields,
                          matchResult.usernameIndexArray[matchResult.mostRelevantFormIndex]
                      )
                  )
                : { kind: "none" };
        const displayedEntries =
            flowChoice.kind === "entry"
                ? this.flagFlowEntry(orderedEntriesWithPreference, flowChoice.entry)
                : orderedEntriesWithPreference;

        if (
            !isMatchedLoginRequest &&
            matchResult.entries[matchResult.mostRelevantFormIndex].length > 0
        ) {
            this.myPort.postMessage({
                entries: displayedEntries
            });

            // Give the user a way to choose an entry interactively
            if (this.config.showFieldIcons !== false) {
                this.keeFieldIcon.addKeeIconToFields(passwordFields, otherFields, displayedEntries);
            }
        }

        // this records the entry that we eventually choose as the one to fill the chosen form with
        let matchingLogin: Entry = null;
        let action: FillAndSubmitAction = { fill: false, submit: false };
        let multipleMatches = false;
        // A username that matches an entry only by its local part is filled but never auto-submitted
        let weakUsernameMatch = false;

        // If we started this fill/submit attempt from certain contexts, we will have
        // been told to ensure we do not perform auto-fill or submit and we'll instead
        // just tell the UI to notify the user about any matches we found. Although
        // we ignore this rule if the user initiated the fill/submit.
        matchResult.cannotAutoFillForm = false;
        matchResult.cannotAutoSubmitForm = false;

        if (automated && matchResult.autofillOnSuccess === false) {
            matchResult.cannotAutoFillForm = true;
        }
        if (automated && matchResult.autosubmitOnSuccess === false) {
            matchResult.cannotAutoSubmitForm = true;
        }
        if (automated && this.flowHint && this.autoSubmitHeldBack(passwordFields, otherFields)) {
            matchResult.cannotAutoSubmitForm = true;
        }

        // No point looking at entry specific preferences if we are not allowed to auto-fill
        if (!matchResult.cannotAutoFillForm) {
            this.Logger.debug("We are allowed to auto-fill this form.");

            // If we've been instructed to fill a specific entry, we need to select that
            // entry and clear any previously set information about an auto-filled entry
            // so it can be set correctly later
            if (entryIndex >= 0) {
                matchingLogin = matchResult.entries[matchResult.mostRelevantFormIndex][entryIndex];
                matchResult.UUID = null;
                matchResult.dbFileName = null;
            }

            let checkMatchingLoginRelevanceThreshold = false;
            if (flowChoice.kind === "entry") {
                this.Logger.debug(
                    "Using the entry from this sign-in. reason: " +
                        flowChoice.reason +
                        ", weak: " +
                        flowChoice.weak +
                        ", ambiguous: " +
                        flowChoice.ambiguous
                );
                matchingLogin = flowChoice.entry;
                multipleMatches = flowChoice.ambiguous;
                weakUsernameMatch = flowChoice.weak;
                checkMatchingLoginRelevanceThreshold = true;
            } else if (flowChoice.kind === "noMatch") {
                this.Logger.info(
                    "The username from this sign-in matches none of the entries, so nothing is filled automatically"
                );
            } else if (
                matchingLogin == null &&
                matchResult.entries[matchResult.mostRelevantFormIndex].length == 1
            ) {
                matchingLogin = matchResult.entries[matchResult.mostRelevantFormIndex][0];
                checkMatchingLoginRelevanceThreshold = true;
            } else if (
                matchResult.UUID != undefined &&
                matchResult.UUID != null &&
                matchResult.UUID != ""
            ) {
                // Skip the relevance tests if we have been told to use a specific UUID
                this.Logger.debug(
                    "We've been told to use an entry with this UUID: " + matchResult.UUID
                );
                for (
                    let count = 0;
                    count < matchResult.entries[matchResult.mostRelevantFormIndex].length;
                    count++
                ) {
                    if (
                        matchResult.entries[matchResult.mostRelevantFormIndex][count].uuid ==
                        matchResult.UUID
                    ) {
                        matchingLogin =
                            matchResult.entries[matchResult.mostRelevantFormIndex][count];
                        break;
                    }
                }
                if (matchingLogin == null) {
                    this.Logger.warn(
                        "Could not find the required KeePass entry. Maybe the website redirected you to a different domain or hostname?"
                    );
                }
            } else if (
                matchingLogin == null &&
                (!matchResult.entries[matchResult.mostRelevantFormIndex] ||
                    !matchResult.entries[matchResult.mostRelevantFormIndex].length)
            ) {
                this.Logger.debug("No entries for form.");
            } else if (matchingLogin == null) {
                this.Logger.debug(
                    "Multiple entries for form, so using preferred or most relevant."
                );
                matchingLogin =
                    orderedEntriesWithPreference.find(e => e.isPreferredMatch) ||
                    orderedEntriesWithPreference[0];
                multipleMatches = true;
                checkMatchingLoginRelevanceThreshold = true;
            }

            if (automated && checkMatchingLoginRelevanceThreshold && matchingLogin != null) {
                if (matchingLogin.relevanceScore < 1) {
                    this.Logger.info(
                        "Our selected entry is not relevant enough to exceed our threshold so will not be auto-filled."
                    );
                    matchingLogin = null;
                } else if (matchingLogin.lowFieldMatchRatio) {
                    this.Logger.info(
                        "Our selected entry has a low field match ratio so will not be auto-filled."
                    );
                    // Hidden fields lower the match ratio, so a hidden login form ends up here and
                    // never reaches the hold-back below. Hold it back too, so that a click that
                    // reveals the form makes page.ts rescan.
                    if (
                        shouldDeferInvisibleAutofill({
                            automated,
                            isMatchedLoginRequest,
                            mustAutoFillForm: matchResult.mustAutoFillForm,
                            loginFieldsEditable: this.editableLoginFields(
                                passwordFields,
                                otherFields,
                                matchResult.usernameIndexArray[matchResult.mostRelevantFormIndex]
                            )
                        })
                    ) {
                        this.hiddenLoginPending = true;
                    }
                    matchingLogin = null;
                } else if (httpsEntryOnHttpPage(window.document.URL, matchingLogin.URLs)) {
                    this.Logger.info(
                        "Our selected entry only has https URLs and this page is http so it will not be auto-filled."
                    );
                    matchingLogin = null;
                }
            }

            if (matchingLogin != null) {
                // Default auto-fill behaviour depends upon whether this is automatic or
                // manual, the corresponding user "automatic" option, if there are one or many matches
                // and the user option to prevent automatic fill due to multiple matches
                const autoFillEnabled =
                    isMatchedLoginRequest ||
                    (automated && multipleMatches && !this.config.autoFillFormsWithMultipleMatches
                        ? false
                        : this.config.autoFillForms);

                // Default auto-submit behaviour depends upon whether this is automatic or manual and the corresponding user option
                const autoSubmitEnabled = isMatchedLoginRequest
                    ? this.config.autoSubmitMatchedForms
                    : this.config.autoSubmitForms;

                action = { fill: autoFillEnabled, submit: autoSubmitEnabled };

                // Override fill preferences from per-entry configuration options
                // unless user explicity selected the matched entry
                if (!isMatchedLoginRequest) {
                    if (matchingLogin.alwaysAutoFill) action.fill = true;
                    if (matchingLogin.neverAutoFill) action.fill = false;
                }

                // Override submit preferences from per-entry configuration options
                if (!isMatchedLoginRequest || !this.config.manualSubmitOverrideProhibited) {
                    if (matchingLogin.alwaysAutoSubmit) action.submit = true;
                    if (matchingLogin.neverAutoSubmit) action.submit = false;
                }
                if (weakUsernameMatch) {
                    action.submit = false;
                    matchResult.cannotAutoSubmitForm = true;
                }

                // Never auto-fill a hidden login form: wait for a user interaction that might reveal it
                const loginFieldsEditable = this.editableLoginFields(
                    passwordFields,
                    otherFields,
                    matchResult.usernameIndexArray[matchResult.mostRelevantFormIndex]
                );
                if (
                    action.fill &&
                    shouldDeferInvisibleAutofill({
                        automated,
                        isMatchedLoginRequest,
                        mustAutoFillForm: matchResult.mustAutoFillForm,
                        loginFieldsEditable
                    })
                ) {
                    this.Logger.info("Not auto-filling an invisible login form (yet)");
                    action.fill = false;
                    action.submit = false;
                    this.hiddenLoginPending = true;
                }

                if (action.fill || matchResult.mustAutoFillForm) {
                    this.Logger.debug("Going to auto-fill a form");
                    this.hiddenLoginPending = false;

                    const features = this.store.state.KeePassDatabases.find(
                        db => db.fileName === matchingLogin.database.fileName
                    ).sessionFeatures;
                    const scoreConfig: FieldMatchScoreConfig = {
                        punishWrongIDAndName:
                            serverAdvertises(features, KPRPC_FIELD_DEFAULT_NAME_AND_ID_EMPTY)
                    };
                    const stepFields = Entry.fieldsForStep(
                        matchingLogin,
                        matchingLogin.matchedStep
                    );
                    const lastFilledOther = this.fillManyFormFields(
                        otherFields,
                        stepFields.filter(f => f.type !== "password"),
                        scoreConfig,
                        automated,
                        fieldHintForm,
                        matchResult.usernameIndexArray[matchResult.mostRelevantFormIndex]
                    );
                    const lastFilledPasswords = this.fillManyFormFields(
                        passwordFields,
                        stepFields.filter(f => f.type === "password"),
                        scoreConfig,
                        automated,
                        fieldHintForm
                    );
                    matchResult.formReadyForSubmit = true;
                    matchResult.lastFilledPasswords = lastFilledPasswords;
                    matchResult.lastFilledOther = lastFilledOther;
                    if (lastFilledPasswords && lastFilledPasswords.length > 0) {
                        submitTargetNeighbour = lastFilledPasswords[0].DOMelement;
                    } else if (lastFilledOther && lastFilledOther.length > 0) {
                        submitTargetNeighbour = lastFilledOther[0].DOMelement;
                    }
                    this.formSaving.updateMatchResult(matchResult);

                    const filledCount =
                        (lastFilledOther?.length ?? 0) + (lastFilledPasswords?.length ?? 0);
                    if (filledCount > 0) {
                        this.reportEntryFilled(
                            matchingLogin,
                            isMatchedLoginRequest || !!matchResult.mustAutoFillForm
                        );
                    }
                }
            }
        }

        // We only do this if any forms were auto-filled successfully
        if (matchResult.formReadyForSubmit) {
            // if we didn't already define a uuid, we set it up now
            if (
                matchResult.UUID == undefined ||
                matchResult.UUID == null ||
                matchResult.UUID == ""
            ) {
                this.Logger.debug("Syncing UUID to: " + matchingLogin.uuid);
                matchResult.UUID = matchingLogin.uuid;
                matchResult.dbFileName = matchingLogin.database.fileName;
            }
        }

        if (
            !matchResult.cannotAutoSubmitForm &&
            (action.submit || matchResult.mustAutoSubmitForm) &&
            matchResult.formReadyForSubmit &&
            mayAutoSubmitForm(passwordlessLogin || fieldHintForm, isMatchedLoginRequest)
        ) {
            this.Logger.info("Auto-submitting form...");
            this.submitForm(form, submitTargetNeighbour, matchingLogin);
        } else if (isMatchedLoginRequest) {
            this.Logger.debug("Matched entry request is not being auto-submitted.");
        } else {
            if (this.matchResult.allMatchingLogins.length > 0) {
                if (automated) {
                    this.Logger.debug("Automatic form fill complete.");
                } else {
                    this.Logger.debug("Manual form fill complete.");
                }
            } else {
                this.Logger.info("Nothing to fill.");
            }
        }
    }

    // True when the sign-in flow says Kee must fill this form without submitting it: its limit on
    // automatic submits is reached, or Kee already auto-submitted this same form a moment ago and the
    // site is showing it again.
    private autoSubmitHeldBack(
        passwordFields: MatchedField[],
        otherFields: MatchedField[]
    ): boolean {
        if (this.flowHint.autoSubmitLimitReached) {
            this.Logger.info(
                "Kee has already submitted this sign-in several times, so this form is filled but not submitted"
            );
            return true;
        }
        const signature = this.formSignatureOfFields(passwordFields, otherFields);
        if ((this.flowHint.priorAutoSubmits ?? []).some(p => p.formSignature === signature)) {
            this.Logger.info(
                "Kee submitted this form a moment ago and the site is showing it again, so it is filled but not submitted"
            );
            return true;
        }
        return false;
    }

    // The same inputs formSaving uses for the signature of a submitted form: a scan that keeps empty
    // password fields and the visible fields of the form.
    private formSignatureOfFields(
        passwordFields: MatchedField[],
        otherFields: MatchedField[]
    ): string {
        return formSignatureOf(
            [...(passwordFields ?? []), ...(otherFields ?? [])],
            el => this.formUtils.isDOMElementVisible(el)
        );
    }

    sortMatchedEntries(entries: Entry[]): Entry[] {
        return entries
            .map(e => new Entry({ ...e }))
            .sort((a, b) => b.relevanceScore - a.relevanceScore);
    }

    // Moves the entry the sign-in flow chose to the front and marks it. The others keep their order.
    flagFlowEntry(orderedEntries: Entry[], chosen: Entry): Entry[] {
        const flagged = new Entry({ ...chosen, isFlowMatch: true });
        return [flagged, ...orderedEntries.filter(e => e !== chosen)];
    }

    flagUserPreferredEntry(orderedEntries: Entry[]): Entry[] {
        const url = new URL(window.document.URL);
        url.hostname = punycode.toUnicode(url.hostname);
        const conf = configManager.siteConfigFor(url.href);
        return orderedEntries.map(
            e =>
                new Entry({
                    ...e,
                    isPreferredMatch: conf.preferredEntryUuid === e.uuid ? true : false
                })
        );
    }

    private findSubmitButton(form: HTMLFormElement, submitTargetNeighbour: HTMLElement) {
        const candidates: SubmitCandidate[] = [];
        const DISTANCE_MAX_SCORE = 100;
        const DISTANCE_DIFFERENCE_FACTOR = 20;
        const VISIBLE_SCORE = 60;
        const CAT_BUTTONINFORM_SCORE = 60;
        const CAT_SUBMITINPUTINFORM_SCORE = 50;
        const CAT_BUTTONOUTSIDEFORM_SCORE = 40;
        const CAT_IMAGEINPUTINFORM_SCORE = 40;
        const CAT_BUTTONINPUTINFORM_SCORE = 30;
        const CAT_BUTTONROLEINFORM_SCORE = 20;
        const CAT_BUTTONROLEOUTSIDEFORM_SCORE = 10;
        let minScoreToWin = 0;
        const distanceCalc = (v, t) => this.commonAncestorDistance(v, t, distanceMap);
        const distanceMap = new Map<Node, number>();
        const fUtils = this.formUtils;

        function verifyPotentialCandidate(value: HTMLElement, score: number) {
            // abort early if we can't win even with a perfect visibility and distance score
            if (minScoreToWin > score + VISIBLE_SCORE + DISTANCE_MAX_SCORE) return;

            const isVisible = fUtils.isDOMElementVisible(value);

            // Some forms are hidden (e.g. Twitter) and simply revealed to the user at a later time
            // Therefore we should only punish based on visibility if the form submitTargetNeighbour is visible.
            if (isVisible || !fUtils.isDOMElementVisible(submitTargetNeighbour)) {
                score += VISIBLE_SCORE;
            }

            // abort early if we can't win even with a perfect visibility and distance score
            if (minScoreToWin > score + DISTANCE_MAX_SCORE) return;

            candidates.push({
                distance: distanceCalc(value, submitTargetNeighbour),
                element: value,
                score: score
            });

            minScoreToWin = score;
        }

        function resolveAriaLabelValues(element: HTMLElement) {
            const labels = [];
            if (element.hasAttribute("aria-label")) {
                labels.push(element.getAttribute("aria-label").toLowerCase());
            }
            element
                .getAttribute("aria-labelledby")
                ?.trim()
                .split(" ")
                .forEach(id => {
                    if (id) {
                        const labelElement = form.ownerDocument.getElementById(id);
                        if (labelElement && labelElement.innerText) {
                            labels.push(labelElement.innerText.toLowerCase());
                        }
                    }
                });

            return labels;
        }

        /*
            In Firefox Array.from...foreach is about 50% faster than the alternative in this comment below... but 20% slower in Chrome.
            const buttons = form.ownerDocument.getElementsByTagName("button");
            for (let i=0; i<buttons.length; i++) {
                const value = buttons[i];
                ...
            */
        // Buttons can sit in the document or in an open shadow root
        const scopes: ParentNode[] = [form.ownerDocument, ...this.scanShadowRoots];
        const inScopes = (selector: string): Element[] =>
            scopes.flatMap(scope => Array.from(scope.querySelectorAll(selector)));

        inScopes("button").forEach((value: HTMLButtonElement) => {
            if (!value.isConnected) return;
            if (!value.type || value.type != "reset") {
                const semanticValues: string[] = [];
                if (value.name) semanticValues.push(value.name.toLowerCase());
                if (value.textContent) semanticValues.push(value.textContent.toLowerCase());
                if (value.value) semanticValues.push(value.value.toLowerCase());
                semanticValues.push(...resolveAriaLabelValues(value));

                let score = this.scoreAdjustmentForMagicWords(
                    semanticValues,
                    50,
                    this.semanticWhitelistCache,
                    this.semanticBlacklistCache
                );
                score +=
                    value.form && value.form == form
                        ? CAT_BUTTONINFORM_SCORE
                        : CAT_BUTTONOUTSIDEFORM_SCORE;

                verifyPotentialCandidate(value, score);
            }
        });

        // A real form's inputs, plus the inputs of its shadow roots (a pseudo form lists those itself)
        const formInputs = (Array.from(form.getElementsByTagName("input")) as HTMLInputElement[]).concat(
            this.formUtils
                .shadowControlsOf(form, this.scanShadowRoots)
                .filter(c => c.localName === "input") as HTMLInputElement[]
        );
        formInputs.forEach(value => {
            if (!value.isConnected) return;
            if (value.type != null) {
                let semanticScore = 0;

                if (value.type == "submit" || value.type == "button") {
                    if (value.name) {
                        semanticScore += this.scoreAdjustmentForMagicWords(
                            [value.name.toLowerCase()],
                            50,
                            this.semanticWhitelistCache,
                            this.semanticBlacklistCache
                        );
                    }

                    // Names are more important but sometimes they don't exist or are random
                    // so check what is actually displayed to the user
                    const semanticValues = [];
                    if (value.value) {
                        semanticValues.push(value.value.toLowerCase());
                    }
                    semanticValues.push(...resolveAriaLabelValues(value));
                    if (semanticValues.length > 0) {
                        semanticScore += this.scoreAdjustmentForMagicWords(
                            semanticValues,
                            40,
                            this.semanticWhitelistCache,
                            this.semanticBlacklistCache
                        );
                    }

                    if (value.id) {
                        semanticScore += this.scoreAdjustmentForMagicWords(
                            [value.id.toLowerCase()],
                            20,
                            this.semanticWhitelistCache,
                            this.semanticBlacklistCache
                        );
                    }
                }

                if (value.type == "submit" || value.type == "button" || value.type == "image") {
                    let score = semanticScore;
                    score +=
                        value.type == "button"
                            ? CAT_BUTTONINPUTINFORM_SCORE
                            : value.type == "image"
                            ? CAT_IMAGEINPUTINFORM_SCORE
                            : CAT_SUBMITINPUTINFORM_SCORE;
                    verifyPotentialCandidate(value, score);
                }
            }
        });

        inScopes("[role=button]:not(button)").forEach(
            (value: any) => {
                if (!value.isConnected) return;
                const semanticValues: string[] = [];

                // technical
                if (value.name) semanticValues.push(value.name.toLowerCase());
                if (value.id) semanticValues.push(value.id.toLowerCase());

                // user visible
                if (value.title) semanticValues.push(value.title.toLowerCase());
                if (value.innerText) semanticValues.push(value.innerText.toLowerCase());
                if (value.dataSet && value.dataSet.length > 0) {
                    if (value.dataSet.tooltip) {
                        semanticValues.push(value.dataSet.tooltip.toLowerCase());
                    }
                }
                semanticValues.push(...resolveAriaLabelValues(value));

                let score = this.scoreAdjustmentForMagicWords(
                    semanticValues,
                    50,
                    this.semanticWhitelistCache,
                    this.semanticBlacklistCache
                );
                score +=
                    value.form && value.form == form
                        ? CAT_BUTTONROLEINFORM_SCORE
                        : CAT_BUTTONROLEOUTSIDEFORM_SCORE;
                verifyPotentialCandidate(value, score);
            }
        );

        if (candidates.length <= 0) return null;
        if (candidates.length === 1) return candidates[0].element;

        const submitElements = candidates.sort((a, b) => {
            if (a.distance > b.distance) return -1;
            if (a.distance < b.distance) return 1;
            return 0;
        });

        const maxDistanceDifference =
            submitElements[0].distance - submitElements[submitElements.length - 1].distance;
        const distanceScore = Math.min(
            DISTANCE_MAX_SCORE,
            DISTANCE_DIFFERENCE_FACTOR * maxDistanceDifference
        );
        let distanceFactor = 1 / submitElements.length;
        let lastDistance = submitElements[0].distance;
        submitElements.forEach((candidate, index, elements) => {
            if (candidate.distance < lastDistance) {
                distanceFactor = (index + 1) / elements.length;
                lastDistance = candidate.distance;
            }
            candidate.score += distanceFactor * distanceScore;
        });

        //TODO:5: more accurate searching of submit buttons, etc. to avoid password resets if possible
        // maybe special cases for common HTML output patterns (e.g. javascript-only ASP.NET forms)

        let maxScore = submitElements[0].score;
        let maxScoreElement = submitElements[0].element;
        for (let i = 1; i < submitElements.length; i++) {
            if (submitElements[i].score > maxScore) {
                maxScore = submitElements[i].score;
                maxScoreElement = submitElements[i].element;
            }
        }
        return maxScoreElement;
    }

    private scoreAdjustmentForMagicWords(
        semanticValues: string[],
        factor: number,
        semanticWhitelistCache,
        semanticBlacklistCache
    ) {
        const goodWords = SUBMIT_WORD_LIST;
        const badWords = NOT_SUBMIT_WORD_LIST;
        let goodScore = false;
        let badScore = false;

        for (let i = 0; i < semanticValues.length; i++) {
            if (goodScore) break;
            if (!semanticValues[i]) continue;
            const semanticValue = semanticValues[i].trim();
            if (!semanticValue) continue;

            if (semanticWhitelistCache[semanticValue] === true) {
                goodScore = true;
                break;
            }
            if (semanticWhitelistCache[semanticValue] === false) {
                continue;
            }
            for (let j = 0; j < goodWords.length; j++) {
                if (semanticValue.indexOf(goodWords[j]) >= 0) {
                    goodScore = true;
                    semanticWhitelistCache[semanticValue] = true;
                    break;
                } else {
                    semanticWhitelistCache[semanticValue] = false;
                }
            }
        }
        for (let i = 0; i < semanticValues.length; i++) {
            if (badScore) break;
            if (!semanticValues[i]) continue;
            const semanticValue = semanticValues[i].trim();
            if (!semanticValue) continue;

            if (semanticBlacklistCache[semanticValue] === true) {
                badScore = true;
                break;
            }
            if (semanticBlacklistCache[semanticValue] === false) {
                continue;
            }
            for (let j = 0; j < badWords.length; j++) {
                if (semanticValue.indexOf(badWords[j]) >= 0) {
                    badScore = true;
                    semanticBlacklistCache[semanticValue] = true;
                    break;
                } else {
                    semanticBlacklistCache[semanticValue] = false;
                }
            }
        }

        if (goodScore && badScore) return 0;
        if (badScore) return -1 * factor;
        if (goodScore) return factor;
        return 0;
    }

    private commonAncestorDistance(nodeA: Node, nodeB: Node, distanceMap: Map<Node, number>) {
        let distance = 1;
        let found = false;
        const pendingMap: Array<Node> = [];
        let pendingMapStartDistance = 0;

        // eslint-disable-next-line no-cond-assign
        while ((nodeA = parentElementAcrossShadow(nodeA))) {
            const cachedNodeDistance = distanceMap.get(nodeA);

            // If we already know how far the parent is we can return early but we may have learnt about more nodes on our way
            if (cachedNodeDistance !== undefined) {
                distance += cachedNodeDistance;
                pendingMapStartDistance = cachedNodeDistance + 1;
                found = true;
                break;
            }

            // we know we don't know how far this node is so lets implicitly store how far we have got so far
            pendingMap.push(nodeA);

            if (isComposedAncestor(nodeA, nodeB)) {
                found = true;
                break;
            }
            distance++;
        }

        if (found) {
            // each node that we came across on our journey can be assigned a value of how far it is from the common parent
            if (pendingMap.length > 0) {
                for (let i = pendingMapStartDistance; i < distance && pendingMap.length > 0; i++) {
                    const node = pendingMap.pop();
                    distanceMap.set(node, i);
                }
            }
            return distance;
        } else {
            // Disconnected node (I guess - probably won't ever happen)
            return 9007199254740991;
        }
    }

    // Tells the background which entry was filled into this frame. Never contains a field value.
    private reportEntryFilled(entry: Entry, manual: boolean) {
        try {
            this.myPort.postMessage({
                entryFilled: {
                    url: window.document.URL,
                    uuid: entry.uuid,
                    dbFileName: entry.database.fileName,
                    manual
                }
            } as AddonMessage);
        } catch (ex) {
            this.Logger.debug("Could not report the filled entry: " + ex);
        }
    }

    // Submit a form
    private submitForm(form: HTMLFormElement, submitTargetNeighbour: HTMLElement, entry: Entry | null) {
        const submitElement = this.findSubmitButton(form, submitTargetNeighbour);

        // Kee's own submit is reported before the save handlers are removed, so it is not lost.
        if (entry) {
            this.formSaving.reportAutoSubmit(form, {
                uuid: entry.uuid,
                dbFileName: entry.database.fileName
            });
        }
        // Avoid searching for matching passwords upon auto-submission
        this.formSaving.removeAllSubmitHandlers();

        // If we've found a button to click, use that; if not, just submit the form.
        if (submitElement != null) {
            this.Logger.debug(
                "Submiting using element: " + (submitElement as any).name + ": " + submitElement.id
            );
            submitElement.click();
        } else {
            this.Logger.debug("Submiting using form");
            form.submit();
        }

        //TODO:5: maybe something like this might be useful? Dunno why a click()
        // above wouldn't be sufficient but maybe some custom event raising might be handy...
        /*
        function simulateClick() {
        var evt = document.createEvent("MouseEvents");
        evt.initMouseEvent("click", true, true, window,
            0, 0, 0, 0, 0, false, false, false, false, 0, null);
        var cb = document.getElementById("checkbox");
        var canceled = !cb.dispatchEvent(evt);
        if(canceled) {
            // A handler called preventDefault
            alert("canceled");
        } else {
            // None of the handlers called preventDefault
            alert("not canceled");
        }
        }
        */
    }

    private calculateRelevanceScore(
        entry: Entry,
        passwordFields: MatchedField[],
        otherFields: MatchedField[],
        formVisible: boolean,
        scoreConfig: FieldMatchScoreConfig,
        visibleFieldCache: VisibleFieldCache
    ) {
        let score = 0;
        let lowFieldMatchRatio = false;

        // Kee 3.4+ no longer considers priority overrides because they were
        // complicated and unreliable even when fully understood.

        // Kee 1.5+ no longer considers action URLs in relevance weighting. Since the only
        // entry entries of interest are already pre-matched by KeePass, this should have been
        // adding negligable accuracy to the form matching.

        score += entry.matchAccuracy;

        // Punish but don't entirely exclude matches against invisible forms
        // This is in addition to the maximum score of invisible fields being limited
        // so that forms with some visible fields but invisible username/password
        // fields (or our best guess at them anyway) are considered a less likely match
        if (!formVisible) score -= 20;

        // This is similar to _fillManyFormFields so might be able to reuse the results in future
        // (but need to watch for changes that invalidate the earlier calculations).

        // Require at least a type match for 2-field forms (e.g. user/pass); 1 missing
        // match for 3 or 4 field forms; etc.
        const minMatchedFieldCountRatio = 0.501;

        const [otherRelevanceScore, otherFieldMatchSuccesses] = this.determineRelevanceScores(
            "other",
            otherFields,
            entry.fields.filter(f => f.type !== "password"),
            scoreConfig,
            visibleFieldCache.other
        );
        const [passwordRelevanceScore, passwordFieldMatchSuccesses] = this.determineRelevanceScores(
            "password",
            passwordFields,
            entry.fields.filter(f => f.type === "password"),
            scoreConfig,
            visibleFieldCache.password
        );

        const totalRelevanceScore = otherRelevanceScore + passwordRelevanceScore;

        // Only consider fields that can ever match above the minimum (essentially
        // ignore empty form or entry fields). Will underestimate number of form
        // fields, resulting in increased match ratio and less accurate relevancy
        // scores for forms that contain a username/password field with no name
        // or id attributes. No idea if this will cause a problem. Seems to.
        // Mitigating by adjusting min relevancy values, etc. so can remove
        // this comment in a few versions if all is good.
        // v3.5 still not good. Have fixed a visibility bug, which exacerbates
        // some other bugs. Will try ignoring non-text/password fields in ratio
        // calculation for autofill (can extend to form selection calculation later if good)
        const formFieldCount = passwordFields
            .concat(otherFields)
            .filter(f => f.field.locators[0].id || f.field.locators[0].name || f.field.value)
            .length;
        const loginFieldCount = entry.fields.filter(
            f => f.locators[0].id || f.locators[0].name || f.value
        ).length;
        // Hidden fields (honeypots, hidden captcha answers, tracking inputs) can never be matched
        // by the entry, so they must not count against the ratio. The cache is built from the same
        // arrays as passwordFields and otherFields, so its password-then-other order matches the
        // concatenated field order. If every countable field looks hidden, fall back to counting
        // them all so a wrong visibility verdict cannot make things worse.
        const countableForAutofill = passwordFields
            .concat(otherFields)
            .map(
                f =>
                    (f.field.type === "password" || f.field.type === "text") &&
                    !!(f.field.locators[0].id || f.field.locators[0].name)
            );
        const visibleFlags = [...visibleFieldCache.password, ...visibleFieldCache.other];
        const visibleCountableForAutofill = countableForAutofill.filter(
            (countable, i) => countable && visibleFlags[i] !== false
        ).length;
        const formFieldCountForAutofill =
            visibleCountableForAutofill > 0
                ? visibleCountableForAutofill
                : countableForAutofill.filter(countable => countable).length;
        const loginFieldCountForAutofill = entry.fields.filter(
            f =>
                (f.type === "password" || f.type === "text") &&
                (f.locators[0].id || f.locators[0].name || f.value)
        ).length;

        const formMatchedFieldCountForAutofill =
            otherFieldMatchSuccesses.filter(s => s === true).length +
            passwordFieldMatchSuccesses.filter(s => s === true).length;

        const numberOfNewPasswordFields = passwordFields.filter(f =>
            f.field.locators[0].autocompleteValues?.some(v => v === "new-password")
        ).length;

        // Limiting to number of entry fields will reduce false positives but
        //increase chance of a valid form being missed.
        // To help with password changing, we treat any known "new password" fields as an automatic match
        const fieldMatchRatioForAutofill =
            Math.min(
                loginFieldCountForAutofill + numberOfNewPasswordFields,
                formMatchedFieldCountForAutofill
            ) / Math.max(1, formFieldCountForAutofill);

        this.Logger.debug(
            "formFieldCount: " +
                formFieldCount +
                ", loginFieldCount: " +
                loginFieldCount +
                ", loginFieldCountForAutofill: " +
                loginFieldCountForAutofill +
                ", formFieldCountForAutofill: " +
                formFieldCountForAutofill +
                ", formMatchedFieldCountForAutofill: " +
                formMatchedFieldCountForAutofill +
                ", numberOfNewPasswordFields: " +
                numberOfNewPasswordFields +
                ", fieldMatchRatio: " +
                fieldMatchRatioForAutofill
        );

        if (fieldMatchRatioForAutofill < minMatchedFieldCountRatio) {
            this.Logger.info(
                entry.uuid +
                    " will be forced to not auto-fill because the form field match ratio (" +
                    fieldMatchRatioForAutofill +
                    ") is not high enough."
            );
            lowFieldMatchRatio = true;
        }

        const averageFieldRelevance =
            totalRelevanceScore / Math.max(formFieldCount, loginFieldCount);
        const adjustedRelevance =
            averageFieldRelevance / (Math.abs(formFieldCount - loginFieldCount) + 1);

        score += adjustedRelevance;

        this.Logger.info("Relevance for " + entry.uuid + " is: " + score);
        return { score: score, lowFieldMatchRatio: lowFieldMatchRatio };
    }

    private determineRelevanceScores(
        debugName: string,
        matchedFields: MatchedField[],
        entryFields: Field[],
        scoreConfig: FieldMatchScoreConfig,
        visibleFieldMap: boolean[]
    ): [number, boolean[]] {
        let totalRelevanceScore = 0;
        const minFieldRelevance = 1;
        const fieldMatchSuccesses: boolean[] = [];

        for (let i = 0; i < matchedFields.length; i++) {
            let mostRelevantScore = 0;
            const formField = matchedFields[i].field;

            if (formField.locators[0].autocompleteValues?.some(v => v === "new-password")) {
                // Record as a successful match for the purposes of match ratio calculations
                // if this is a new password field as part of a change password form. So we
                // don't affect the selection of the form or entry to fill but when all
                // else is equal, we will have a higher chance of auto-filling the existing
                // user name and password fields.
                fieldMatchSuccesses[i] = true;
            }

            for (let j = 0; j < entryFields.length; j++) {
                const fmScore = this.calculateFieldMatchScore(
                    matchedFields[i],
                    entryFields[j],
                    scoreConfig,
                    visibleFieldMap[i]
                );
                this.Logger.debug(
                    "Suitability of putting " +
                        debugName +
                        " field " +
                        j +
                        " into form field " +
                        i +
                        " (id: " +
                        formField.locators[0].id +
                        ") is " +
                        fmScore
                );
                if (fmScore > mostRelevantScore) {
                    mostRelevantScore = fmScore;
                }
                const fmScoreForRatio = fmScore - (visibleFieldMap[i] ? 0 : 10);
                if (
                    (formField.type === "text" || formField.type === "password") &&
                    fmScoreForRatio >= minFieldRelevance &&
                    entryFields[j].value &&
                    !fieldMatchSuccesses[i]
                ) {
                    fieldMatchSuccesses[i] = true;
                }
                if (
                    matchedFields[i].highestScore == null ||
                    fmScore > matchedFields[i].highestScore
                ) {
                    matchedFields[i].highestScore = fmScore;
                }
            }
            totalRelevanceScore += mostRelevantScore;
        }
        return [totalRelevanceScore, fieldMatchSuccesses];
    }

    public removeKeeIconFromAllFields() {
        this.keeFieldIcon.removeKeeIconFromAllFields();
    }

    // The background's sign-in offer for this page (conditional autofill). Only the top frame is told.
    public setSignInOffer(available: boolean) {
        this.keeFieldIcon.setSignInOffer(available);
    }
}
