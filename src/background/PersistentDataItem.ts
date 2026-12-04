import type { SubmittedData } from "../common/SubmittedData";

export class PersistentDataItem {
    itemType: "submittedData";
    submittedData?: SubmittedData;
    creationDate: Date;
    // A pending offer that should not raise the badge or animation (a username-only step of a
    // sign-in still in progress). The popup still lists it.
    quiet?: boolean;
}
