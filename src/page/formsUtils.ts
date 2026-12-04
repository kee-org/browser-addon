import { KeeLogger } from "../common/Logger";
import { MatchedField } from "./MatchedField";
import { Field } from "../common/model/Field";
import { isVisible } from "./visibility";
import { LoginControl, findUsernameIndex } from "./loginFields";
import {
    ShadowFormControl,
    controlsInShadowRoots,
    findOpenShadowRoots,
    outermostLightElement
} from "./shadowDom";

/*
  This contains code related to the management and manipulation of forms and form fields.
*/

/*
 * Identifies a form's shape without any values: the type, id and name of each visible password or
 * text field. Order does not matter and a locator that appears twice counts once. Callers must pass
 * fields from the same kind of scan (see formSaving) so that the fill side and the submit side agree.
 */
export function formSignatureOf(
    fields: MatchedField[],
    isShown: (el: HTMLElement) => boolean
): string {
    const parts = new Set<string>();
    for (const f of fields) {
        if (f.field.type !== "password" && f.field.type !== "text") continue;
        if (!isShown(f.DOMelement)) continue;
        const locator = f.field.locators[0];
        parts.add(`${locator?.type}:${locator?.id ?? ""}:${locator?.name ?? ""}`);
    }
    return [...parts].sort().join("|");
}

export class FormUtils {
    findLoginOps = [];
    matchResults = [];
    Logger: KeeLogger;

    constructor(logger: KeeLogger) {
        this.Logger = logger;
    }

    countAllDocuments(frame: Window) {
        if (!this.isUriWeCanFill(frame.location)) return 0;

        let localDocCount = 1;

        if (frame.frames.length > 0) {
            const frames = frame.frames;
            for (let i = 0; i < frames.length; i++) {
                localDocCount += this.countAllDocuments(frames[i]);
            }
        }
        return localDocCount;
    }

    isUriWeCanFill(uri) {
        if (uri.protocol == "http:" || uri.protocol == "https:" || uri.protocol == "file:") {
            return true;
        }
        return false;
    }

    isATextFormFieldType(type) {
        if (
            type == "checkbox" ||
            type == "select-one" ||
            type == "radio" ||
            type == "password" ||
            type == "hidden" ||
            type == "submit" ||
            type == "button" ||
            type == "file" ||
            type == "image" ||
            type == "reset"
        ) {
            return false;
        } else return true;
    }

    /*
     * The controls to inspect for a form: its own elements, plus the controls in open shadow roots
     * under it. A shadow root belongs to the real form when its outermost host is inside the form.
     * Pseudo forms are plain objects whose elements already include their shadow controls.
     */
    private controlsOf(form, shadowRoots?: ShadowRoot[]): ArrayLike<any> {
        if (!(form instanceof HTMLFormElement)) return form.elements;
        return [...Array.from(form.elements), ...this.shadowControlsOf(form, shadowRoots)];
    }

    /*
     * The <input> and <select> elements in open shadow roots that belong to a real form (its outermost
     * host is inside the form). Empty for a pseudo form. Pass the scan's shadow roots when there are
     * some, or they are found by walking the form.
     */
    public shadowControlsOf(form, shadowRoots?: ShadowRoot[]): ShadowFormControl[] {
        if (!(form instanceof HTMLFormElement)) return [];
        const roots = shadowRoots ?? findOpenShadowRoots(form).roots;
        return controlsInShadowRoots(
            roots.filter(root => form.contains(outermostLightElement(root.host)))
        );
    }

    /*
     * getFormFields
     *
     * Returns the index of the username field in otherFields, and the password fields and other
     * fields found in the form. The username is chosen by findUsernameIndex (see loginFields.ts).
     * actualUsernameIndex is -1 when the form has no username.
     *
     * Can handle complex forms by trying to figure out what the
     * relevant fields are.
     *
     * Returns: { actualUsernameIndex, pwFields, otherFields }
     * all arrays are standard javascript arrays
     *
     * shadowRoots are the open shadow roots of the document, when the caller has already walked
     * it for this scan. Without them, the shadow roots under a real form are found by walking the form.
     * A pseudo form (see FormFilling.scanForOrphanedFields) already lists its shadow controls.
     */
    public getFormFields(
        form,
        isSubmission: boolean,
        maximumFieldCount: number,
        shadowRoots?: ShadowRoot[]
    ) {
        const pwFields: MatchedField[] = [];
        const otherFields: MatchedField[] = [];
        const allFields: {
            index: number;
            element: MatchedField;
            type: string;
        }[] = [];

        // search the DOM for any form fields we might be interested in
        const elements = this.controlsOf(form, shadowRoots);
        const totalElements = elements.length;
        const elementLimit = totalElements < 2000 ? totalElements : 2000;
        for (let i = 0; i < elementLimit; i++) {
            const element = elements[i];
            if (allFields.length > maximumFieldCount) {
                throw new Error("Too many fields");
            }
            if (
                element.localName.toLowerCase() == "object" ||
                element.localName.toLowerCase() == "keygen" ||
                element.localName.toLowerCase() == "output" ||
                (element.localName.toLowerCase() != "input" &&
                    (element.type == undefined || element.type == null))
            ) {
                continue; // maybe it's something un-interesting
            }

            const domType: string = element.type.toLowerCase();

            if (domType == "fieldset") continue; // not interested in fieldsets

            if (
                domType != "password" &&
                !this.isATextFormFieldType(domType) &&
                domType != "checkbox" &&
                domType != "radio" &&
                domType != "select-one"
            ) {
                continue; // ignoring other form types
            }

            if (domType == "radio" && isSubmission && element.checked == false) continue;
            if (domType == "password" && isSubmission && !element.value) continue;
            if (domType == "select-one" && isSubmission && !element.value) continue;

            this.Logger.debug(`processing field with domtype ${domType}...`);
            allFields[allFields.length] = {
                index: i,
                element: new MatchedField(),
                type: domType
            };
            let fieldValue = element.value;
            if (domType == "checkbox") {
                if (element.checked) fieldValue = "KEEFOX_CHECKED_FLAG_TRUE";
                else fieldValue = "KEEFOX_CHECKED_FLAG_FALSE";
            }
            const field = Field.fromDOM(element, domType, fieldValue);
            allFields[allFields.length - 1].element.field = field;
            allFields[allFields.length - 1].element.DOMelement = element;

            if (element.keeInitialDetectedValue == null) {
                element.keeInitialDetectedValue = fieldValue;
            }
        }

        // The username is only used to display and fill the username and to order the fields of a
        // saved login, so an inaccurate choice does not change which form is detected or filled.
        const controls = allFields.map((f): LoginControl => {
            const element = f.element.DOMelement;
            const kind = f.type == "password" ? "password" : this.isATextFormFieldType(f.type) ? "text" : "other";
            // A submitted username is one the user typed, so an empty field is never the username.
            const usable =
                kind == "text" &&
                this.isDOMElementVisible(element) &&
                (!isSubmission || !!element.value);
            return { element, kind, usable };
        });
        const usernameField = allFields[findUsernameIndex(controls)]?.element ?? null;
        this.Logger.debug("username field found: " + (usernameField !== null));

        let otherCount = 0;
        let actualUsernameIndex = -1;

        // separate the field data into appropriate variables
        for (let i = 0; i < allFields.length; i++) {
            if (allFields[i].type == "password") pwFields[pwFields.length] = allFields[i].element;
            else if (
                this.isATextFormFieldType(allFields[i].type) ||
                allFields[i].type == "checkbox" ||
                allFields[i].type == "radio" ||
                allFields[i].type == "select-one"
            ) {
                otherFields[otherFields.length] = allFields[i].element;
                if (allFields[i].element === usernameField) actualUsernameIndex = otherCount;
                otherCount++;
            }
        }

        this.Logger.debug("actualUsernameIndex: " + actualUsernameIndex);
        this.Logger.debug("otherFields.length:" + otherFields.length);

        return {
            actualUsernameIndex,
            pwFields,
            otherFields
        };
    }

    // Visibility results are memoised per element until clearVisibilityCache() is called at the
    // start of each form scan or fill, because the page can change between those operations.
    private visibilityCache = new WeakMap<Element, boolean>();

    public clearVisibilityCache() {
        this.visibilityCache = new WeakMap<Element, boolean>();
    }

    public isDOMElementVisible(element: HTMLElement) {
        let visible = this.visibilityCache.get(element);
        if (visible === undefined) {
            visible = isVisible(element);
            this.visibilityCache.set(element, visible);
        }
        return visible;
    }
}
