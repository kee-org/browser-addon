// Tells the background which field the password generator (shown in the popup) was opened for, and
// whether that field can take the password. Only the page's own DOM is read here.
import type { GeneratorTarget } from "../common/AddonMessage";
import { passwordRulesAttribute } from "../common/passwordRules";
import { currentContextTarget, isFillableTarget, rememberContextTarget } from "./fieldFill";
import { deepActiveElement } from "./shadowDom";

// The passwordrules attribute of a password field, if it has a usable one. Only read here; the
// background parses it and the server validates the resulting profile.
function passwordRulesOf(field: Element): string | undefined {
    if (field.tagName !== "INPUT" || (field as HTMLInputElement).type !== "password") return undefined;
    return passwordRulesAttribute(field.getAttribute("passwordrules"));
}

// "contextMenu": the field of the last right-click, which trackContextMenuTargets remembered.
// "command": the focused field, which is remembered here so that Insert can find it later.
// Anything else, or a field that cannot take a value, gives canInsert false.
export function describeGeneratorTarget(insertFrom: "contextMenu" | "command" | undefined): GeneratorTarget {
    let field: Element | null = null;
    if (insertFrom === "contextMenu") {
        field = currentContextTarget();
    } else if (insertFrom === "command") {
        field = deepActiveElement(document);
        if (isFillableTarget(field)) rememberContextTarget(field);
    }
    if (!isFillableTarget(field)) return { canInsert: false };
    const passwordRules = passwordRulesOf(field);
    return passwordRules === undefined ? { canInsert: true } : { canInsert: true, passwordRules };
}
