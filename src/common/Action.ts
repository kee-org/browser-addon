export const enum Action {
    DetectForms = "detectForms",
    ResetForms = "resetForms",
    GetPasswordProfiles = "getPasswordProfiles",
    GeneratePassword = "generatePassword",
    ManualFill = "manualFill",
    Primary = "primary",
    // The page frame's field icon was clicked by the user: open the popup with that frame's matches (page -> background).
    ShowMatchesInPopup = "showMatchesInPopup",
    PageHide = "pageHide",
    OpenKeePass = "openkeepass",
    // Bring the connected Kee Vault desktop app to the front (popup -> background).
    OpenKeeVault = "openkeevault",
    CreateEntry = "createEntry",
    UpdateEntry = "updateEntry",
    FindChangePasswordUrl = "findChangePasswordUrl",
    // Background asks the page frame whether it holds a field that can take the generated password.
    QueryGeneratorTarget = "queryGeneratorTarget",
    // The page's answer to QueryGeneratorTarget (page -> background).
    QueryGeneratorTargetResult = "queryGeneratorTargetResult",
    // The popup's generator asks to insert its password into the recorded field (popup -> background).
    InsertGeneratedPassword = "insertGeneratedPassword",
    // The popup's generator reports that the user used its password (copied, inserted or applied), so the server can store its backup (popup -> background).
    BackupGeneratedPassword = "backupGeneratedPassword",
    // Background asks the page frame to fill its recorded field (background -> page).
    FillContextTarget = "fillContextTarget",
    // The page's answer to FillContextTarget (page -> background).
    FillContextTargetResult = "fillContextTargetResult",
    // Background asks the page frames to blur their focused field, which closes a browser dropdown
    // (such as form history) that stops the popup from opening (background -> page).
    DismissFieldOverlays = "dismissFieldOverlays",
    // The user said the account carried over from an earlier sign-in step is wrong (popup -> background).
    ForgetSignInFlow = "forgetSignInFlow"
}
