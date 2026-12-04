import { FormUtils, formSignatureOf } from "./formsUtils";
import { MatchResult } from "./MatchResult";
import { FilledField } from "./FilledField";
import { KeeLogger } from "../common/Logger";
import { configManager } from "../common/ConfigManager";
import type { AddonMessage } from "../common/AddonMessage";
import type {
    FlowEntryRef,
    LocatorSummary,
    StepRole,
    SubmitStepInfo
} from "../common/signInFlowTypes";
import { MatchedField } from "./MatchedField";
import { Field } from "../common/model/Field";
import { isMaskedValue } from "../common/maskedValue";
import punycode from "punycode/";

// A click on a submit button and the form's submit event that follows it are two events for one
// attempt. Further events for the same form within this window (ms) are ignored.
const DUPLICATE_SUBMIT_WINDOW_MS = 1000;

// The form's fields as a submit sees them: the username field and the password and other fields
// that are non-empty. The unfiltered lists are used for the signature.
interface SubmittedFormScan {
    usernameField: MatchedField | null;
    nonEmptyPasswordFields: MatchedField[];
    nonEmptyOtherFields: MatchedField[];
    formSignature: string;
}

interface SubmitHandlerAttachment {
    target: HTMLElement;
    handler: (e: Event) => void;
    form: HTMLFormElement;
    // Fields where pressing Enter counts as a submit attempt, and the listener attached to each.
    enterFields: HTMLElement[];
    keyHandler: (e: KeyboardEvent) => void;
}

export class FormSaving {
    private Logger: KeeLogger;
    private formUtils: FormUtils;
    private SubmitHandlerAttachments: SubmitHandlerAttachment[] = [];
    private lastHandledSubmit: { form: HTMLFormElement; time: number } = null;
    private matchResult: MatchResult; //TODO:5: May be overkill to have all this data available for saving

    constructor(private myPort: chrome.runtime.Port, logger: KeeLogger, formUtils: FormUtils) {
        this.Logger = logger;
        this.formUtils = formUtils;
    }

    // enterFields are inputs where pressing Enter is treated as a submit attempt. Pseudo forms
    // (fields outside any real form) never fire a submit event, and pages whose scripts cancel the
    // default Enter action don't either, so Enter in a login field is the only signal for them.
    public addSubmitHandler(
        target: HTMLElement,
        formToSubmit: HTMLFormElement,
        enterFields: HTMLElement[] = []
    ) {
        // Rescans re-attach handlers to the same targets; don't stack duplicate listeners.
        let attachment = this.SubmitHandlerAttachments.find(
            a => a.target === target && a.form === formToSubmit
        );
        if (!attachment) {
            const handler = (e: Event) => this.submitHandler(e, formToSubmit);
            const keyHandler = (e: KeyboardEvent) => {
                if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
                this.submitHandler(e, formToSubmit);
            };
            attachment = {
                target: target,
                form: formToSubmit,
                handler: handler,
                enterFields: [],
                keyHandler: keyHandler
            };
            this.SubmitHandlerAttachments.push(attachment);
            if (target) target.addEventListener("click", handler);
            formToSubmit.addEventListener("submit", handler);
        }

        // A rescan may find Enter fields that were not there before; attach only the new ones.
        for (const field of new Set(enterFields)) {
            if (!field || attachment.enterFields.includes(field)) continue;
            attachment.enterFields.push(field);
            field.addEventListener("keydown", attachment.keyHandler);
        }
    }

    public removeAllSubmitHandlers() {
        this.SubmitHandlerAttachments.forEach(attachment => {
            if (attachment.target) {
                attachment.target.removeEventListener("click", attachment.handler);
            }
            attachment.form.removeEventListener("submit", attachment.handler);
            attachment.enterFields.forEach(field =>
                field.removeEventListener("keydown", attachment.keyHandler)
            );
        });
        this.SubmitHandlerAttachments = [];
    }

    public updateMatchResult(matchResult: MatchResult) {
        this.matchResult = matchResult;
    }

    // This won't always be called before all event handlers on the web page so on
    // some sites we will store invalid data (in cases where the login scripts
    // mangle the contents of the fields before submitting them).
    //TODO:5: Possibly could slightly reduce incidence of this problem by listening
    // to every click on the document body or tracking all input events but performance?
    private submitHandler(e: Event, form: HTMLFormElement) {
        this.Logger.debug("submitHandler called");

        // The click and the submit event for one attempt both reach here; only evaluate the first.
        const now = Date.now();
        if (
            this.lastHandledSubmit &&
            this.lastHandledSubmit.form === form &&
            now - this.lastHandledSubmit.time < DUPLICATE_SUBMIT_WINDOW_MS
        ) {
            this.Logger.debug("ignoring duplicate submit event for the same form");
            return;
        }
        this.lastHandledSubmit = { form, time: now };

        // Handlers stay attached so that a further attempt on this page (e.g. after a wrong
        // password) is also evaluated.
        const doc = form.ownerDocument;
        const url = this.pageUrlOf(doc);

        const conf = configManager.siteConfigFor(url.href);
        if (conf.preventSaveNotification) return;

        let isPasswordChangeForm = false;
        let isRegistrationForm = false;

        // Get the appropriate fields from the form.
        const passwordFields: MatchedField[] = [];
        let scanResult: {
            otherFields: MatchedField[];
            actualUsernameIndex?: number;
            pwFields?: MatchedField[];
        };
        let formSignature: string;
        try {
            scanResult = this.formUtils.getFormFields(form, true, 50);
            formSignature = this.formSignatureFor(form);
        } catch (ex) {
            this.Logger.warn("Lost interest in this form after finding too many fields" + ex);
            return;
        }
        const usernameIndex = scanResult.actualUsernameIndex;
        const usernameField = usernameIndex >= 0 ? scanResult.otherFields[usernameIndex] : null;
        const passwords = scanResult.pwFields;
        const otherFields = scanResult.otherFields;

        if (passwords.length > 1) {
            // could be password change form or multi-password login form or sign up form
            // naive duplicate finder - more than sufficient for the number of passwords per domain
            let twoPasswordsMatchIndex = -1;
            for (let i = 0; i < passwords.length && twoPasswordsMatchIndex == -1; i++) {
                for (let j = i + 1; j < passwords.length && twoPasswordsMatchIndex == -1; j++) {
                    // Identical masked values are placeholders, not a matching pair of passwords.
                    if (
                        passwords[j].field.value == passwords[i].field.value &&
                        !isMaskedValue(passwords[j].field.value)
                    ) {
                        twoPasswordsMatchIndex = j;
                    }
                }
            }

            if (twoPasswordsMatchIndex == -1) {
                // either mis-typed password change form, single password change box form or multi-password login/signup, assuming latter.
                this.Logger.debug("multiple passwords found (with no identical values)");

                for (let i = 0; i < passwords.length; i++) passwordFields.push(passwords[i]);

                //TODO:5: try to distinguish between multi-password login/signup and typo. maybe: if username exists and matches existing password it is a typo, else multi-password
                //return;
            } // it's probably a password change form, but may be a sign-up form
            else {
                // we need to ignore any fields that were presented to the
                // user as either "old password" or "retype new password"

                this.Logger.debug(
                    "Looks like a password change form or new registration form has been submitted"
                );
                // there may be more than one pair of matches - though, we're plucking for the first one
                // we know the index of one matching password

                // if there are only two passwords we already know that they match
                if (passwords.length == 2) {
                    passwordFields.push(passwords[0]);
                    //TODO:5: it is also reasonably likely that this indicates a
                    // sign-up form rather than a password change form. decide
                    // which here and flag which one it is. for now, we just assume
                    // it's a sign-up form becuase that is more useful for the user in many cases
                    isPasswordChangeForm = false;
                    isRegistrationForm = true;
                } else {
                    // Here we assume that any form with 3 passwords on it
                    // is much more likely to be a change password form than
                    // a sign-up form (obviously there will be exceptions but
                    // this is the best we can do for now)
                    // BUT: have not yet implemented reliable password change feature...
                    isPasswordChangeForm = false;
                    isRegistrationForm = false;

                    passwordFields.push(passwords[twoPasswordsMatchIndex]);
                }
            }
        } else if (passwords != null && passwords[0] != null && passwords[0] != undefined) {
            passwordFields.push(passwords[0]);
        }
        // at this point, at least one passwordField has been chosen and an
        // oldPasswordField has been chosen if applicable.
        // we have also determined whether this form fill is likely to
        // be a new registration form or password change form

        // A password the site replaced with mask characters is not a real password, so it is
        // treated as empty here. Only password fields are affected.
        const nonEmptyPasswordFields = this.removeEmptyFields(passwordFields).filter(
            f => !isMaskedValue(f.field.value)
        );
        const nonEmptyOtherFields = this.removeEmptyFields(otherFields);

        // Find the first filled password that is not being submitted or has a changed value
        const differentPassword =
            !this.matchResult ||
            !this.matchResult.lastFilledPasswords ||
            this.hasFieldBeenModified(nonEmptyPasswordFields, this.matchResult.lastFilledPasswords);

        // Find the first filled other field that is not being submitted or has a changed value
        const differentOther =
            !this.matchResult ||
            !this.matchResult.lastFilledOther ||
            this.hasFieldBeenModified(nonEmptyOtherFields, this.matchResult.lastFilledOther);

        if (differentPassword || differentOther) {
            const submittedData = {
                url: url.href,
                // The username index is into otherFields, which still holds the empty fields.
                fields: Field.combineDomFieldLists(
                    nonEmptyOtherFields.indexOf(usernameField),
                    nonEmptyOtherFields.map(f => f.field),
                    nonEmptyPasswordFields.map(f => f.field)
                ),
                title: doc.title || url.hostname,
                isPasswordChangeForm,
                isRegistrationForm
            };

            const submitStep = this.submitStepFor(
                form,
                usernameField,
                nonEmptyPasswordFields,
                nonEmptyOtherFields,
                formSignature,
                e.isTrusted,
                false
            );
            this.myPort.postMessage({ submittedData, submitStep } as AddonMessage);
        } else {
            // Kee's own filled credentials were submitted unchanged. Only the username is sent: the
            // background uses it to withdraw an earlier offer for the same login.
            const username = this.usernameValueOf(nonEmptyOtherFields);
            const submitStep = this.submitStepFor(
                form,
                usernameField,
                nonEmptyPasswordFields,
                nonEmptyOtherFields,
                formSignature,
                e.isTrusted,
                false
            );
            this.myPort.postMessage({
                filledLoginSubmitted: { url: url.href, username },
                submitStep
            } as AddonMessage);
        }
    }

    // Kee submitted the form itself, using the entry it filled. Kee's own submit is not a user
    // submit, so submitHandler is not involved, and the handlers have already been removed.
    // The username is the one Kee filled, so it is reported even when the page has preventSaveNotification.
    public reportAutoSubmit(form: HTMLFormElement, entry: FlowEntryRef) {
        try {
            const url = this.pageUrlOf(form.ownerDocument);
            const scan = this.formUtils.getFormFields(form, true, 50);
            const usernameField =
                scan.actualUsernameIndex >= 0 ? scan.otherFields[scan.actualUsernameIndex] : null;
            const nonEmptyPasswordFields = this.removeEmptyFields(scan.pwFields ?? []).filter(
                f => !isMaskedValue(f.field.value)
            );
            const nonEmptyOtherFields = this.removeEmptyFields(scan.otherFields);
            const username = this.usernameValueOf(nonEmptyOtherFields);

            const submitStep = this.submitStepFor(
                form,
                usernameField,
                nonEmptyPasswordFields,
                nonEmptyOtherFields,
                this.formSignatureFor(form),
                true,
                true
            );
            submitStep.filledEntry = entry;
            if (username) submitStep.usernameOrigin = "filled";

            this.myPort.postMessage({
                filledLoginSubmitted: { url: url.href, username },
                submitStep
            } as AddonMessage);
        } catch (ex) {
            this.Logger.debug("Could not report an automatic submit: " + ex);
        }
    }

    private pageUrlOf(doc: Document): URL {
        const url = new URL(doc.URL);
        url.hostname = punycode.toUnicode(url.hostname);
        return url;
    }

    // Taken from a scan without the submit filter, which is the scan the fill side uses. The submit
    // filter drops empty password fields, so the two would otherwise differ for the same form.
    private formSignatureFor(form: HTMLFormElement): string {
        const scan = this.formUtils.getFormFields(form, false, 50);
        return formSignatureOf(
            [...(scan.pwFields ?? []), ...scan.otherFields],
            el => this.formUtils.isDOMElementVisible(el)
        );
    }

    // The first non-empty text field. This is the username sent with a login signal.
    private usernameValueOf(nonEmptyOtherFields: MatchedField[]): string | undefined {
        return nonEmptyOtherFields.find(f => f.field.type === "text")?.field.value;
    }

    // Roles, origin and locator of a submitted step. Never includes a field value.
    private submitStepFor(
        form: HTMLFormElement,
        usernameField: MatchedField | null,
        nonEmptyPasswordFields: MatchedField[],
        nonEmptyOtherFields: MatchedField[],
        formSignature: string,
        trusted: boolean,
        autoSubmitted: boolean
    ): SubmitStepInfo {
        const roles: StepRole[] = [];
        const hasUsername = !!usernameField?.field.value;
        if (hasUsername) roles.push("username");
        if (nonEmptyPasswordFields.length > 0) roles.push("password");
        // Checkboxes always hold a value, checked or not, so they are not counted as other input.
        if (
            nonEmptyOtherFields.some(f => f !== usernameField && f.field.type !== "boolean")
        ) {
            roles.push("other");
        }

        const step: SubmitStepInfo = { formSignature, roles, trusted, autoSubmitted };
        if (hasUsername) {
            step.usernameOrigin = this.usernameOriginOf(usernameField);
            step.usernameLocator = this.locatorSummaryOf(usernameField);
        }
        const filledEntry = this.filledEntryFor(form);
        if (filledEntry) step.filledEntry = filledEntry;
        return step;
    }

    private usernameOriginOf(usernameField: MatchedField): "typed" | "filled" {
        const filled = this.matchResult?.lastFilledOther ?? [];
        const wasFilled = filled.some(
            f => f.DOMelement === usernameField.DOMelement && f.value === usernameField.field.value
        );
        return wasFilled ? "filled" : "typed";
    }

    private locatorSummaryOf(field: MatchedField): LocatorSummary {
        const locator = field.field.locators[0];
        const summary: LocatorSummary = { type: locator?.type ?? "" };
        if (locator?.id) summary.id = locator.id;
        if (locator?.name) summary.name = locator.name;
        if (locator?.autocompleteValues?.length) summary.autocomplete = locator.autocompleteValues;
        return summary;
    }

    // The entry the matching fill used, when Kee filled something into this form.
    private filledEntryFor(form: HTMLFormElement): FlowEntryRef | undefined {
        const uuid = this.matchResult?.UUID;
        const dbFileName = this.matchResult?.dbFileName;
        if (typeof uuid !== "string" || !uuid) return undefined;
        if (typeof dbFileName !== "string" || !dbFileName) return undefined;

        const filled = [
            ...(this.matchResult.lastFilledOther ?? []),
            ...(this.matchResult.lastFilledPasswords ?? [])
        ];
        if (!filled.some(f => this.isInForm(f.DOMelement, form))) return undefined;
        return { uuid, dbFileName };
    }

    // Pseudo forms (see FormFilling.scanForOrphanedFields) are plain objects, not HTMLFormElements.
    private isInForm(el: HTMLElement, form: HTMLFormElement): boolean {
        if (form instanceof HTMLFormElement) return form.contains(el);
        return Array.from((form as any).elements ?? []).includes(el);
    }

    private removeEmptyFields(fields: MatchedField[]) {
        return fields.filter(f => f.field.value || f.field.type === "boolean");
    }

    private isMaskedPasswordElement(element: HTMLInputElement | HTMLSelectElement) {
        return (
            element instanceof HTMLInputElement &&
            element.type === "password" &&
            isMaskedValue(element.value)
        );
    }

    private hasFieldBeenModified(
        newlySubmittedFields: MatchedField[],
        previouslyFilledFields: FilledField[]
    ) {
        return !!previouslyFilledFields.find(filledField => {
            const submittedField = newlySubmittedFields.find(
                f => filledField.DOMelement == f.DOMelement
            );

            // A filled password that the site has since masked is not a user change.
            if (!submittedField && this.isMaskedPasswordElement(filledField.DOMelement)) {
                return false;
            }

            // If we haven't submitted the same DOM element we filled in
            if (!submittedField) return true;

            if (submittedField.field.value != filledField.value) return true;

            return false;
        });
    }
}
