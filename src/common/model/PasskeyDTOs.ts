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
}

export interface PasskeyDbInfo {
    dbFileName: string;
    dbName: string;
    canCreate: boolean;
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
}

export interface CreatePasskeyResponse {
    credentialId: string;
    attestationObject: string;
    entryUuid: string;
    dbFileName: string;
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

export interface GetPasskeyAssertionResponse {
    credentialId: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
}
