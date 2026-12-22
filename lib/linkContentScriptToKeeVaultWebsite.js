// Mirrors the feature constants in src/common/FeatureFlags.ts. This file is copied verbatim and cannot import them, so update it by hand when those change.
window.KeeAddonSupportedFeatures = [
    "KPRPC_FEATURE_BROWSER_HOSTED",
    "KPRPC_FEATURE_VERSION_1_6",
    "KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING",
    "BROWSER_SETTINGS_SYNC",
    "KPRPC_FEATURE_DTO_V2",
    "KPRPC_FEATURE_ICON_REFERENCES",
    "KPRPC_FEATURE_ICON_SET_1",
    "KPRPC_FEATURE_PASSKEYS"];

function messageToKeeAddon(detail) {
    const ourScriptTag = document.getElementById("keeVaultMagic_existsExactlyHere");
    const eventName = ourScriptTag.dataset["kvCustomEventNameFromPage"];
    var messageEvent = new CustomEvent(eventName, {"detail":detail});
    document.dispatchEvent(messageEvent);
}

function initKeeAddonLink() {
    const ourScriptTag = document.getElementById("keeVaultMagic_existsExactlyHere");
    const eventName = ourScriptTag.dataset["kvCustomEventNameToPage"];
    var KeeAddonEnabledEvent = new CustomEvent('KeeAddonEnabled', {"detail":eventName});
    document.dispatchEvent(KeeAddonEnabledEvent);
    console.log("Kee addon link activated");
}

if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", initKeeAddonLink); }
else { initKeeAddonLink() }
console.log("Kee addon link injected");
