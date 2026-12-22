// Wire DTOs for the KeePassRPC passkey methods (PASSKEYS_PLAN.md section 14.2). Plain interfaces only:
// no methods, no classes (see src/common/model/README.md). Binary values are base64url without padding.
// There is deliberately no userVerified field and no group list in v1 (14.5, coordinator decision 1).

export interface PasskeyInfo {
    entryUuid: string;
    dbFileName: string;
    dbName: string;
    groupPath: string;
    title: string;
    username: string;
    credentialId: string;
    rpId: string;
    createdAt: string | null;
    lastUsedAt: string | null;
    backupEligible: boolean;
    // COSE algorithm of the stored key (V2-C2). Always -7 today: the store lists only P-256 keys.
    alg: number;
}

export interface PasskeyDbInfo {
    dbFileName: string;
    dbName: string;
    canCreate: boolean;
    // User verification methods this database can perform now (V2-C2). Absent means none.
    userVerification?: string[];
}

export interface FindPasskeysRequest {
    rpId: string;
    origin: string;
    credentialIds: string[] | null;
    dbFileName: string | null;
}

export interface FindPasskeysResponse {
    passkeys: PasskeyInfo[];
    databases: PasskeyDbInfo[];
}

// GetPasskeyCapabilities takes no parameters and reads no database (V2-C2). A missing member means
// "not available": no user verification methods, and ES256 only.
export interface GetPasskeyCapabilitiesResponse {
    userVerification?: string[];
    algorithms?: number[];
}

export interface CreatePasskeyRequest {
    requestId: string;
    dbFileName: string;
    parentGroupUuid: string | null;
    existingEntryUuid: string | null;
    rpId: string;
    rpName: string;
    userHandle: string;
    userName: string;
    userDisplayName: string;
    origin: string;
    challenge: string;
    clientDataJson: string;
    excludeCredentialIds: string[];
    uv: "required" | "preferred" | "discouraged";
    // Only for an automatic upgrade (F4): "conditional", with existingEntryUuid set. Absent for every other create.
    mediation?: "conditional";
}

export interface CreatePasskeyResponse {
    credentialId: string;
    attestationObject: string;
    entryUuid: string;
    dbFileName: string;
}

// SignalPasskeys (F6): the WebAuthn Signal API. Strict per kind: a member that does not apply to the kind is not
// sent. The server replies with an empty object and never reveals what it did with the signal.
export interface SignalPasskeysRequest {
    requestId: string;
    rpId: string;
    origin: string;
    kind: "unknownCredential" | "allAcceptedCredentials" | "currentUserDetails";
    credentialId?: string;
    userHandle?: string;
    acceptedCredentialIds?: string[];
    name?: string;
    displayName?: string;
}

export interface GetPasskeyAssertionRequest {
    requestId: string;
    dbFileName: string;
    entryUuid: string;
    credentialId: string;
    rpId: string;
    origin: string;
    challenge: string;
    clientDataJson: string;
    uv: "required" | "preferred" | "discouraged";
    includeUserHandle: boolean;
}

// RemovePasskey (F5). The reply is an empty object; extra members are ignored (V2-C4).
export interface RemovePasskeyRequest {
    requestId: string;
    dbFileName: string;
    entryUuid: string;
    credentialId: string;
    mode: "passkey" | "entry";
}

export interface GetPasskeyAssertionResponse {
    credentialId: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
    // COSE_Key (77 bytes, canonical ES256), base64url. The server derives it from the stored key; it is
    // never read from an entry string or stored. The extension verifies the signature with it.
    credentialPublicKey: string;
}
