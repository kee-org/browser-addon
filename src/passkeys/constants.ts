// Fixed values and limits shared by the passkey modules. Pure: no imports, no side effects.
// Limits are enforced by the validators in optionsSchema.ts and messages.ts before any use.

export const ES256_ALG = -7;
export const ATTACHMENT_PLATFORM = "platform";
export const AAGUID_LENGTH = 16;

// Random values (tokens, request ids, bridge tokens) are 128 bits: 16 bytes, 22 base64url characters.
export const TOKEN_CHARS = 22;

export const RP_ID_MAX_LENGTH = 253;
export const ORIGIN_MAX_LENGTH = 2048;
export const CHALLENGE_MAX_BYTES = 1024;
export const USER_ID_MIN_BYTES = 1;
export const USER_ID_MAX_BYTES = 64;
export const CREDENTIAL_ID_MIN_BYTES = 1;
export const CREDENTIAL_ID_MAX_BYTES = 1023;
export const LIST_MAX_ENTRIES = 64;
export const ALGS_MAX_ENTRIES = 16;

// Display strings are truncated to this many characters before they reach a validator.
export const DISPLAY_STRING_MAX_CHARS = 128;
// Upper bound for other short schema strings (RP ID as supplied, enum-like options).
export const SCHEMA_STRING_MAX_CHARS = 512;
export const HINT_DOC_ORIGIN_MAX_CHARS = 2048;
export const GROUP_UUID_MAX_CHARS = 64;
// Groups listed for the consent window's "Save to" choice (all creatable databases together).
export const GROUP_LIST_MAX = 500;
export const INDEX_MAX = 1023;
export const CALL_ID_MAX = 0x7fffffff;

// Result blobs (clientDataJSON, attestationObject, authenticatorData, signature) travel base64url.
export const RESULT_BLOB_MAX_BYTES = 6144;

// Hard cap on the JSON size of any bridge or dialog message (6.2, 7.2).
export const MESSAGE_MAX_CHARS = 32 * 1024;

// Object and array sizes accepted from any message or option bag.
export const MAX_OBJECT_KEYS = 32;

// CBOR decoding limits: attestation and COSE structures are shallow and small.
export const CBOR_MAX_DEPTH = 4;
export const CBOR_MAX_INPUT_BYTES = 16 * 1024;

// Tag of the one-time page-to-bridge handshake message (PASSKEYS_PLAN 7.2). Neutral on purpose: it must not
// identify Kee to the page. Shared by the MAIN wrapper and the isolated bridge.
export const HS_TAG = "wa-hs-1";

// Passkey signals (F6, the WebAuthn Signal API): at most this many accepted credential ids per signal, and a
// text member (name, displayName) of at most this many UTF-8 bytes. Both follow the server contract.
export const SIGNAL_IDS_MAX = 256;
export const SIGNAL_TEXT_MAX_BYTES = 256;
