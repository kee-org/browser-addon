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
    ForgetSignInFlow = "forgetSignInFlow",
    // The popup asks the background to remove a passkey from an entry, or to move a passkey-only entry
    // to the recycle bin (popup -> background, toolbar popup port only).
    RemovePasskey = "removePasskey",
    // The background's answer to RemovePasskey (background -> popup).
    RemovePasskeyResult = "removePasskeyResult",
    // Conditional sign-in (F3): whether the tab's top frame should show the field icon for an available
    // credential (background -> top frame page only). The message carries one boolean and nothing else.
    PasskeyOffer = "passkeyOffer",
    // The popup asks for the notice of the last automatic passkey upgrade (F4). The answer is the passkeyUpgradeNotice field.
    TakePasskeyUpgradeNotice = "takePasskeyUpgradeNotice"
}
