import { Field } from "./model/Field";

// An existing entry that the submitted password would update (C8). Only identifiers and a display
// label are stored here, never any password data.
export interface UpdateTarget {
    uuid: string;
    dbFileName: string;
    // The matched entry's username, or its title when it has no username.
    label: string;
}

export interface SubmittedData {
    url: string;
    fields: Field[];
    title: string;
    isPasswordChangeForm: boolean;
    isRegistrationForm: boolean;
    // Set only when the submitted username is already saved with a different password.
    updateTarget?: UpdateTarget;
    // Set when the username was submitted on an earlier step of the same sign-in and added here.
    // site is the site key where it was typed; step is that step's number.
    usernameCarriedFrom?: { site: string; step: number };
}
