// Every feature name used by the add-on is defined once here. Check them with serverAdvertises(),
// never with a literal string, so that a typo cannot silently disable a feature.

// Offered by the client (see FeatureFlags.offered below).
export const KPRPC_FEATURE_VERSION_1_6 = "KPRPC_FEATURE_VERSION_1_6";
export const KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING = "KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING";
export const KPRPC_FEATURE_BROWSER_HOSTED = "KPRPC_FEATURE_BROWSER_HOSTED";
export const BROWSER_SETTINGS_SYNC = "BROWSER_SETTINGS_SYNC";
export const KPRPC_FEATURE_DTO_V2 = "KPRPC_FEATURE_DTO_V2";
export const KPRPC_FEATURE_PASSKEYS = "KPRPC_FEATURE_PASSKEYS";
export const KPRPC_FEATURE_ICON_REFERENCES = "KPRPC_FEATURE_ICON_REFERENCES";
export const KPRPC_FEATURE_ICON_SET_1 = "KPRPC_FEATURE_ICON_SET_1";

// Required of the server (see FeatureFlags.required below).
export const KPRPC_GENERAL_CLIENTS = "KPRPC_GENERAL_CLIENTS";
export const KPRPC_SECURITY_FIX_20200729 = "KPRPC_SECURITY_FIX_20200729";
export const KPRPC_FEATURE_DTO_V2_R2 = "KPRPC_FEATURE_DTO_V2_R2";

// Server-advertised features (not in FeatureFlags.offered, so the client never asks for them).
// KeePassRPC lists PASSWORD_LEAK_STATUS when it reports passwordLeaked/passwordLeakCount on v2
// entries, and ENTRY_EXPIRY_WRITE when it accepts expiryTime on AddEntry/UpdateEntry.
export const KPRPC_FEATURE_PASSWORD_LEAK_STATUS = "KPRPC_FEATURE_PASSWORD_LEAK_STATUS";
export const KPRPC_FEATURE_ENTRY_EXPIRY_WRITE = "KPRPC_FEATURE_ENTRY_EXPIRY_WRITE";
export const KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE = "KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE";
export const KPRPC_OPEN_AND_FOCUS_DATABASE = "KPRPC_OPEN_AND_FOCUS_DATABASE";
export const KPRPC_FEATURE_ENTRY_URL_REPLACEMENT = "KPRPC_FEATURE_ENTRY_URL_REPLACEMENT";
export const KPRPC_FIELD_DEFAULT_NAME_AND_ID_EMPTY = "KPRPC_FIELD_DEFAULT_NAME_AND_ID_EMPTY";

// True when the server's advertised feature list contains the given flag.
export function serverAdvertises(features: string[], flag: string): boolean {
    return features.includes(flag);
}

export class FeatureFlags {
    public static readonly offered: string[] = [
        // Full feature set as of KeeFox 1.6
        KPRPC_FEATURE_VERSION_1_6,

        // Trivial example showing how we've added a new client feature
        KPRPC_FEATURE_WARN_USER_WHEN_FEATURE_MISSING,

        // This version can communicate with a browser-hosted server
        KPRPC_FEATURE_BROWSER_HOSTED,

        // Sync settings across multiple browsers and devices
        BROWSER_SETTINGS_SYNC,

        // We understand the KPRPC v2 DTO format
        KPRPC_FEATURE_DTO_V2,

        // Passkeys (WebAuthn) stored in KeePass. Offered to every server; the passkey RPCs are only used
        // with servers that also advertise the flag and DTO v2 R2 (serverSupportsPasskeys below).
        KPRPC_FEATURE_PASSKEYS,


        // We understand icon references ({ refId } and { index }) in v2 DTOs and fetch the icon
        // collections needed to resolve them (AllDatabasesAndIcons, AllIcons). We do not offer
        // KPRPC_FEATURE_ICON_SET_1 (below) because we bundle the standard icons.
        //
        // This is offered to every server on the websocket setup handshake, including v1-only ones
        // (KeePassRPC 2.0.0-2.0.2). That is safe because:
        // - Offered features are only stored by name. The server rejects a call only when a feature
        //   that method needs is missing, and it does not reject for unknown offered features.
        // - It is not in `required`, so servers without it still connect.
        // - The v1 DTOs (iconImageData strings) have no reference members, so v1 responses do not
        //   change. References appear only in v2 DTOs, which are used only with _R2 servers.
        KPRPC_FEATURE_ICON_REFERENCES,

        // We bundle the standard KeePass icons (src/background/StandardIconData.ts), so the server need
        // not send them in AllIcons / AllDatabasesAndIcons. Servers that do not know the flag ignore it.
        KPRPC_FEATURE_ICON_SET_1

        // in the rare event that we want to check for the absense of a feature
        // we would add a feature flag along the lines of "KPRPC_FEATURE_REMOVED_INCOMPATIBLE_THING_X"
    ];

    public static readonly required: string[] = [
        // Full feature set as of KeeFox 1.6
        KPRPC_FEATURE_VERSION_1_6,

        // Allow clients without the name KeeFox to connect
        KPRPC_GENERAL_CLIENTS,

        // Require the security fix released on 29th July 2020
        KPRPC_SECURITY_FIX_20200729,

        // Includes important security fixes so is not optional
        KPRPC_FEATURE_DTO_V2_R2
    ];

    // Required of Kee Vault (event session) servers. Same as `required` except KPRPC_FEATURE_DTO_V2_R2,
    // so Kee Vault 1 (DTO v1) can still connect while Kee Vault 2 rolls out. Kee Vault 2 advertises
    // R2 and is used in v2 mode automatically (serverSupportsDtoV2), with no add-on release needed.
    // KeePassRPC (websocket) servers still need R2 for its security fixes.
    // TODO:5: drop this once Kee Vault 1 is retired, and check event sessions against `required`.
    public static readonly requiredEventSession: string[] = FeatureFlags.required.filter(
        feature => feature !== KPRPC_FEATURE_DTO_V2_R2
    );

    // Servers that advertise KPRPC_FEATURE_DTO_V2 but not the _R2 revision (KeePassRPC 2.0.0-2.0.2)
    // have known DTO v2 bugs, so we deliberately only use v2 with servers that advertise _R2.
    public static serverSupportsDtoV2(features: string[]): boolean {
        return serverAdvertises(features, KPRPC_FEATURE_DTO_V2_R2);
    }

    // Passkey RPCs need the passkey flag and the DTO v2 R2 revision (the passkey DTOs are v2 shapes).
    public static serverSupportsPasskeys(features: string[]): boolean {
        return serverAdvertises(features, KPRPC_FEATURE_PASSKEYS) && FeatureFlags.serverSupportsDtoV2(features);
    }

    // Entry expiry can be written (AddEntry/UpdateEntry expiryTime). Needs DTO v2 R2 as well, because
    // expiry is only ever sent in v2 payloads.
    public static serverSupportsEntryExpiryWrite(features: string[]): boolean {
        return (
            serverAdvertises(features, KPRPC_FEATURE_ENTRY_EXPIRY_WRITE) &&
            FeatureFlags.serverSupportsDtoV2(features)
        );
    }

    // Server-advertised only (not in `offered`): the server implements GeneratePasswordFromProfile
    // when it lists this feature. Kee Vault does not, so its event session never reports it.
    public static serverSupportsCustomPasswordProfile(features: string[]): boolean {
        return serverAdvertises(features, KPRPC_FEATURE_CUSTOM_PASSWORD_PROFILE);
    }

    // DTO v2 R2 servers (KeePassRPC 2.1+, Kee Vault 2) provide GeneratePasswordWithoutBackup,
    // GeneratePasswordFromProfileWithoutBackup and BackupGeneratedPassword, so a generated password
    // is only stored when the user uses it. No separate feature flag exists: R2 presence means the
    // new methods exist. Servers without R2 back up every generated password themselves.
    public static serverSupportsGeneratedPasswordBackupOnUse(features: string[]): boolean {
        return FeatureFlags.serverSupportsDtoV2(features);
    }

    // Kee Vault 2 desktop advertises BROWSER_SETTINGS_SYNC on its WebSocket session and implements
    // GetAddonSettings / UpdateAddonSettings there. KeePassRPC never advertises it, so it gets no settings calls.
    public static serverSupportsSettingsSync(features: string[]): boolean {
        return serverAdvertises(features, BROWSER_SETTINGS_SYNC);
    }

    // True when the features came from a WebSocket server that is the Kee Vault desktop app rather
    // than KeePass. Only meaningful for WebSocket features: the Kee Vault web app (event session)
    // advertises settings sync too. BROWSER_SETTINGS_SYNC is the marker because KeePassRPC never
    // advertises it (see serverSupportsSettingsSync).
    public static websocketServerIsKeeVault(features: string[]): boolean {
        return FeatureFlags.serverSupportsSettingsSync(features);
    }

    // Server-advertised only: OpenAndFocusDatabase brings the server's window to the front.
    // KeePassRPC has it; the Kee Vault desktop app advertises it from the version that implements it.
    public static serverSupportsOpenAndFocusDatabase(features: string[]): boolean {
        return serverAdvertises(features, KPRPC_OPEN_AND_FOCUS_DATABASE);
    }
}
