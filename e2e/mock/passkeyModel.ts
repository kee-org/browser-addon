import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign } from "crypto";
import publicSuffixList from "@gorhill/publicsuffixlist";
import { pslData } from "../../src/common/PublicSuffixListData";
import { defaultLoginFields, isInRecycleBin, MockDatabase, MockEntry, StoredPasskey, usableParentGroup } from "./vaultModel";

// The passkey methods of the mock KeePassRPC server: FindPasskeys, CreatePasskey, GetPasskeyAssertion,
// GetPasskeyCapabilities, RemovePasskey (F5) and SignalPasskeys (F6, the WebAuthn Signal API). The rules follow KeePassRPC/Passkeys/PasskeyRpc.cs and
// docs/passkeys-protocol.md in the KeePassRPC repository: the same checks in the same order, the same
// error codes (the message starts with the code), the same encodings, and the same stored fields.
//
// Deliberate differences, all because the mock has no KeePass UI:
//  - the groups of a database are modelled (vaultModel.ts), and the recycle bin is a group flag. An entry
//    in the recycle bin cannot take a passkey, and a new entry never goes into it;
//  - "hidden from Kee" is not modelled (entries have no such state here);
//  - the client features are not checked (an event session always offers what the extension sends).
//
// Corruption switches replace one part of a reply after the server has done its work, to check that
// the extension rejects a reply the server did not mean to send (PASSKEYS_PLAN SI-5, SI-19c, F-28).
// They apply to the next reply of a kind they fit and then clear. On get, "publicKey" flips one byte of x
// inside the credentialPublicKey the server returns (the extension must refuse the reply, Option B).

// The server's PSL is the one KeePassRPC uses for the RP ID rule. Labels are ASCII in every test, so
// the punycode step (which the extension applies) is the identity here.
publicSuffixList.parse(pslData, (domain: string) => domain);

export type PasskeyCorruption = "rpIdHash" | "uv" | "aaguid" | "signature" | "signatureShape" | "publicKey";

const CREATE_CORRUPTIONS: PasskeyCorruption[] = ["rpIdHash", "uv", "aaguid"];
const GET_CORRUPTIONS: PasskeyCorruption[] = ["rpIdHash", "uv", "signature", "signatureShape", "publicKey"];

export type PasskeyReply = { result: unknown } | { error: { code: number; message: string } };

// A JSON-RPC error code for server-side failures. The extension reads only the message.
const SERVER_ERROR = -32000;

const REQUEST_ID_BYTES = 16;
const REPLAY_WINDOW_MS = 10 * 60 * 1000;
const REPLAY_MAX = 512;
const MAX_CREDENTIAL_IDS = 64;
const CREDENTIAL_ID_MIN = 16;
const CREDENTIAL_ID_MAX = 1023;
const USER_HANDLE_MAX = 64;
const CHALLENGE_MAX = 1024;
const TEXT_MAX_BYTES = 256;
const RP_ID_MAX = 253;
const SIGNAL_IDS_MAX = 256;
const SIGNAL_TEXT_MAX_BYTES = 256;
const SIGNAL_COMMON = ["requestId", "rpId", "origin", "kind"];
// The members of each SignalPasskeys kind, as [name, required]. Any other member is refused (strict per kind).
const SIGNAL_MEMBERS: Record<string, [string, boolean][]> = {
    unknownCredential: [["credentialId", true]],
    allAcceptedCredentials: [["userHandle", true], ["acceptedCredentialIds", true]],
    currentUserDetails: [["userHandle", true], ["name", true], ["displayName", false]]
};

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;
const FLAG_AT = 0x40;

const DNS_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const ORIGIN_SHAPE = /^(https|http):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:([0-9]{1,5}))?$/;
const LOCALHOST_IPV4 = /^127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const PLAIN_ASCII = /^[\x21-\x7e]+$/;

class PasskeyFailure extends Error {
    constructor(readonly code: string, reason: string) {
        super(`${code}: ${reason}`);
    }
}

function failWith(code: string, reason: string): never {
    throw new PasskeyFailure(code, reason);
}

function invalid(field: string): never {
    failWith("PASSKEY_INVALID_ARGUMENT", `invalid ${field}`);
}

// Strict base64url (RFC 4648 section 5, no padding): the alphabet, a valid length, and a value that
// re-encodes to the same text. Anything else is null.
function strictB64u(value: unknown): Buffer | null {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) return null;
    const bytes = Buffer.from(value, "base64url");
    return bytes.toString("base64url") === value ? bytes : null;
}

function strictBytes(value: unknown, min: number, max: number, field: string): Buffer {
    const bytes = strictB64u(value);
    if (!bytes || bytes.length < min || bytes.length > max) invalid(field);
    return bytes;
}

function objectOf(value: unknown): Record<string, any> {
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid("request");
    return value as Record<string, any>;
}

function credentialIdList(value: unknown): Buffer[] {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_CREDENTIAL_IDS) invalid("credentialIds");
    return value.map(v => strictBytes(v, CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX, "credentialIds"));
}

function checkText(value: unknown, field: string): void {
    if (value !== null && value !== undefined && Buffer.byteLength(String(value), "utf8") > TEXT_MAX_BYTES) invalid(field);
}

function checkUv(value: unknown): void {
    if (value !== "required" && value !== "preferred" && value !== "discouraged") invalid("uv");
}

// CreatePasskey mediation (F4, the server's contract): absent is a modal create. "conditional" is an automatic upgrade,
// which needs existingEntryUuid. Any other value is refused. Returns whether the create is conditional.
function createMediation(value: unknown, existingEntryUuid: unknown): boolean {
    if (value === undefined || value === null) return false;
    if (value !== "conditional") failWith("PASSKEY_INVALID_ARGUMENT", "mediation must be absent or conditional");
    if (typeof existingEntryUuid !== "string" || existingEntryUuid.length === 0) {
        failWith("PASSKEY_INVALID_ARGUMENT", "a conditional create needs existingEntryUuid");
    }
    return true;
}

// ---- origin and RP ID (RpIdValidator.cs) ------------------------------------------------------------

function isLocalhostFamily(host: string): boolean {
    return host === "localhost" || host.endsWith(".localhost") || LOCALHOST_IPV4.test(host) || host === "[::1]";
}

function isCanonicalNonDefaultPort(scheme: string, digits: string): boolean {
    const port = Number(digits);
    if (!(port > 0 && port <= 65535) || String(port) !== digits) return false;
    return port !== (scheme === "https" ? 443 : 80);
}

// The reason an origin or RP ID is refused, or null when both are acceptable.
function originOrRpIdFailure(origin: unknown, rpId: unknown): string | null {
    const shape = typeof origin === "string" ? ORIGIN_SHAPE.exec(origin) : null;
    if (!shape) return "origin";
    const [, scheme, host, , digits] = shape;
    if (digits !== undefined && !isCanonicalNonDefaultPort(scheme, digits)) return "origin";
    if (!host.startsWith("[") && !DNS_NAME.test(host)) return "origin";
    if (scheme === "http" && !isLocalhostFamily(host)) return "insecure";

    if (typeof rpId !== "string" || rpId.length === 0 || rpId.length > RP_ID_MAX) return "length";
    if (!DNS_NAME.test(rpId)) return "syntax";
    if (!(host === rpId || host.endsWith("." + rpId))) return "not-a-suffix";
    if (rpId === "localhost") return null;
    if (!rpId.includes(".")) return "single-label";
    // A public suffix has no registrable domain, so the lookup gives nothing.
    if (!publicSuffixList.getDomain(rpId)) return "public-suffix";
    return null;
}

function validateOriginAndRpId(origin: unknown, rpId: unknown): void {
    const reason = originOrRpIdFailure(origin, rpId);
    if (reason !== null) failWith("PASSKEY_RPID_INVALID", reason);
}

// The canonical clientDataJSON the server builds (ClientDataCanonical.cs). Ordinal equality only.
function clientDataMatches(received: unknown, type: string, challenge: string, origin: string): boolean {
    if (typeof received !== "string" || !PLAIN_ASCII.test(origin) || origin.includes('"') || origin.includes("\\")) {
        return false;
    }
    return received === `{"type":"${type}","challenge":"${challenge}","origin":"${origin}","crossOrigin":false}`;
}

// ---- CBOR and COSE (only what the attestation object needs) ----------------------------------------

class CborMap {
    constructor(readonly pairs: Array<[unknown, unknown]>) {}
}

function cborHead(major: number, n: number): Buffer {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
    if (n < 0x10000) {
        const b = Buffer.alloc(3);
        b[0] = (major << 5) | 25;
        b.writeUInt16BE(n, 1);
        return b;
    }
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
}

function cborEncode(value: unknown): Buffer {
    if (typeof value === "number") return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
    if (typeof value === "string") {
        const text = Buffer.from(value, "utf8");
        return Buffer.concat([cborHead(3, text.length), text]);
    }
    if (value instanceof Uint8Array) return Buffer.concat([cborHead(2, value.length), Buffer.from(value)]);
    if (value instanceof CborMap) {
        return Buffer.concat([
            cborHead(5, value.pairs.length),
            ...value.pairs.flatMap(([k, v]) => [cborEncode(k), cborEncode(v)])
        ]);
    }
    throw new Error("unsupported CBOR value");
}

function sha256(data: Buffer): Buffer {
    return createHash("sha256").update(data).digest();
}

function leftPad32(bytes: Buffer): Buffer {
    return bytes.length >= 32 ? bytes : Buffer.concat([Buffer.alloc(32 - bytes.length), bytes]);
}

// A new P-256 key pair: the PKCS#8 PEM that is stored, and the public point for the COSE key.
function newKeyPair(): { privateKeyPem: string; x: Buffer; y: Buffer } {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = createPublicKey(privateKey).export({ format: "jwk" }) as { x: string; y: string };
    return {
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        x: leftPad32(Buffer.from(jwk.x, "base64url")),
        y: leftPad32(Buffer.from(jwk.y, "base64url"))
    };
}

// The canonical ES256 COSE_Key (CTAP2 canonical order, 77 bytes), as used in attested credential data.
function coseKeyBytes(x: Buffer, y: Buffer): Buffer {
    return cborEncode(
        new CborMap([
            [1, 2],
            [3, -7],
            [-1, 1],
            [-2, x],
            [-3, y]
        ])
    );
}

// The COSE_Key of a stored passkey, derived from its private key. The server returns it with every
// assertion (credentialPublicKey), so the extension can verify the signature.
function cosePublicKeyOf(privateKeyPem: string): Buffer {
    const jwk = createPublicKey(privateKeyPem).export({ format: "jwk" }) as { x: string; y: string };
    return coseKeyBytes(leftPad32(Buffer.from(jwk.x, "base64url")), leftPad32(Buffer.from(jwk.y, "base64url")));
}

// authenticatorData for an attested credential: the RP ID hash, flags, a zero counter, a zero AAGUID,
// the credential id and the ES256 COSE key (WebAuthn 6.5.1).
function attestedAuthData(rpIdHash: Buffer, flags: number, credentialId: Buffer, x: Buffer, y: Buffer): Buffer {
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(credentialId.length, 0);
    return Buffer.concat([
        rpIdHash,
        Buffer.from([flags]),
        Buffer.alloc(4),
        Buffer.alloc(16),
        idLength,
        credentialId,
        coseKeyBytes(x, y)
    ]);
}

// An entry that has expired is never returned or used (passkeys-protocol.md, FindPasskeys).
function eligible(entry: MockEntry, now: number): boolean {
    return !entry.expiryTime || Date.parse(entry.expiryTime) > now;
}

function b64u(bytes: Buffer): string {
    return bytes.toString("base64url");
}

// Serialised like KeePassRPC's JSON: null members are left out.
function withoutNulls(object: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(object).filter(([, v]) => v !== null));
}

export class PasskeyModel {
    // Switches. A test sets them and reset() restores them.
    // databasesOpen = false: every database is locked or closed (no passkey is found, and create and get
    // report PASSKEY_NOT_FOUND).
    databasesOpen = true;
    // canCreate = false: the databases report canCreate false, and create fails with PASSKEY_DB_NOT_WRITABLE.
    canCreate = true;
    // Milliseconds to hold each FindPasskeys reply (the extension gives up after its own budget).
    findDelayMs = 0;
    // The next reply that fits this corruption is altered (see the header).
    corruptNext: PasskeyCorruption | null = null;
    // The next CreatePasskey or GetPasskeyAssertion fails with this code (a server error after the user
    // approved, PASSKEYS_PLAN 9.2). Nothing is stored or consumed. FindPasskeys is not affected.
    failNext: "PASSKEY_STORAGE_FAILED" | "PASSKEY_INTERNAL" | null = null;

    private replay = new Map<string, number>();

    reset(): void {
        this.databasesOpen = true;
        this.canCreate = true;
        this.findDelayMs = 0;
        this.corruptNext = null;
        this.failNext = null;
        this.replay.clear();
    }

    // Runs one passkey method. `databases` is the mock's vault (passkeys are stored in its entries).
    call(method: string, request: unknown, databases: MockDatabase[], now: number): PasskeyReply {
        // GetPasskeyCapabilities reads nothing and never consumes the switch for the next create or sign.
        if (this.failNext !== null && method !== "FindPasskeys" && method !== "GetPasskeyCapabilities" && method !== "SignalPasskeys") {
            const code = this.failNext;
            this.failNext = null;
            return { error: { code: SERVER_ERROR, message: `${code}: the server could not complete the request` } };
        }
        try {
            if (method === "FindPasskeys") return { result: this.find(request, databases, now) };
            if (method === "CreatePasskey") return { result: this.create(request, databases, now) };
            if (method === "GetPasskeyAssertion") return { result: this.assertion(request, databases, now) };
            // V2-C2: always these values today (no user verification, ES256 only). Reads no database.
            if (method === "GetPasskeyCapabilities") return { result: { userVerification: [], algorithms: [-7] } };
            if (method === "RemovePasskey") return { result: this.remove(request, databases, now) };
            if (method === "SignalPasskeys") return { result: this.signal(request, databases, now) };
            throw new Error(`not a passkey method: ${method}`);
        } catch (e) {
            if (e instanceof PasskeyFailure) return { error: { code: SERVER_ERROR, message: e.message } };
            throw e;
        }
    }

    private searchedDatabases(dbFileName: unknown, databases: MockDatabase[]): MockDatabase[] {
        if (!this.databasesOpen) return [];
        if (typeof dbFileName === "string" && dbFileName.length > 0) return databases.filter(d => d.fileName === dbFileName);
        return databases;
    }

    // Create and get name exactly one open database. An empty name matches nothing (SelectOrNotFound).
    private selectOrNotFound(dbFileName: unknown, databases: MockDatabase[]): MockDatabase {
        const named = typeof dbFileName === "string" && dbFileName.length > 0;
        const db = this.databasesOpen && named ? databases.find(d => d.fileName === dbFileName) : undefined;
        if (!db) failWith("PASSKEY_NOT_FOUND", "no open database matches dbFileName");
        return db;
    }

    private checkRequestId(value: unknown, now: number): void {
        const bytes = strictB64u(value);
        if (!bytes || bytes.length !== REQUEST_ID_BYTES) invalid("requestId");
        for (const [id, at] of this.replay) {
            if (now - at >= REPLAY_WINDOW_MS) this.replay.delete(id);
        }
        const key = value as string;
        if (this.replay.has(key)) failWith("PASSKEY_REPLAY", "requestId was already used");
        this.replay.set(key, now);
        if (this.replay.size > REPLAY_MAX) this.replay.delete(this.replay.keys().next().value as string);
    }

    private takeCorruption(kinds: PasskeyCorruption[]): PasskeyCorruption | null {
        if (this.corruptNext === null || !kinds.includes(this.corruptNext)) return null;
        const kind = this.corruptNext;
        this.corruptNext = null;
        return kind;
    }

    private find(request: unknown, databases: MockDatabase[], now: number): Record<string, unknown> {
        const r = objectOf(request);
        validateOriginAndRpId(r.origin, r.rpId);
        const ids = credentialIdList(r.credentialIds);
        const passkeys: Record<string, unknown>[] = [];
        const dbInfo: Record<string, unknown>[] = [];
        for (const db of this.searchedDatabases(r.dbFileName, databases)) {
            // userVerification: [] (V2-C2): no user verification method is available yet (F9 not built).
            dbInfo.push({ dbFileName: db.fileName, dbName: db.name, canCreate: this.canCreate, userVerification: [] });
            for (const entry of db.entries) {
                const pk = entry.passkey;
                // An entry in the recycle bin has no live passkey (RemovePasskey mode "entry", F5).
                if (!pk || pk.rpId !== r.rpId || pk.unknownToSite || !eligible(entry, now) || isInRecycleBin(db, entry.groupUuid)) continue;
                if (ids.length > 0 && !ids.some(id => id.equals(pk.credentialId))) continue;
                passkeys.push({
                    entryUuid: entry.uniqueID,
                    dbFileName: db.fileName,
                    dbName: db.name,
                    groupPath: "",
                    title: entry.title,
                    username: pk.userName,
                    credentialId: b64u(pk.credentialId),
                    rpId: pk.rpId,
                    createdAt: pk.createdAt,
                    lastUsedAt: null,
                    backupEligible: true,
                    // The key classifier only lists P-256 keys, so the algorithm is always ES256 (V2-C2).
                    alg: -7
                });
            }
        }
        return { passkeys, databases: dbInfo };
    }

    private credentialExists(databases: MockDatabase[], rpId: string, ids: Buffer[], now: number): boolean {
        return this.searchedDatabases(null, databases).some(db =>
            db.entries.some(
                e =>
                    e.passkey &&
                    e.passkey.rpId === rpId &&
                    eligible(e, now) &&
                    !isInRecycleBin(db, e.groupUuid) &&
                    ids.some(id => id.equals(e.passkey.credentialId))
            )
        );
    }

    private create(request: unknown, databases: MockDatabase[], now: number): Record<string, unknown> {
        const r = objectOf(request);
        const db = this.selectOrNotFound(r.dbFileName, databases);
        if (!this.canCreate) failWith("PASSKEY_DB_NOT_WRITABLE", "the database does not accept new passkeys");
        this.checkRequestId(r.requestId, now);
        strictBytes(r.challenge, 1, CHALLENGE_MAX, "challenge");
        const userHandle = strictBytes(r.userHandle, 1, USER_HANDLE_MAX, "userHandle");
        checkText(r.rpName, "rpName");
        checkText(r.userName, "userName");
        checkText(r.userDisplayName, "userDisplayName");
        const excluded = credentialIdList(r.excludeCredentialIds);
        checkUv(r.uv);
        const conditional = createMediation(r.mediation, r.existingEntryUuid);
        validateOriginAndRpId(r.origin, r.rpId);
        if (!clientDataMatches(r.clientDataJson, "webauthn.create", r.challenge, r.origin)) {
            failWith("PASSKEY_CLIENTDATA_MISMATCH", "clientDataJson does not match the request");
        }
        if (r.uv === "required") failWith("PASSKEY_UV_UNAVAILABLE", "user verification is not available");
        if (excluded.length > 0 && this.credentialExists(databases, r.rpId, excluded, now)) {
            failWith("PASSKEY_EXCLUDED", "a passkey for this site is already stored");
        }

        // passkeys-protocol.md, CreatePasskey and "For an existing entry": the entry must be in this database,
        // outside the recycle bin, and have no KPEX_PASSKEY* string.
        let existing: MockEntry | undefined;
        if (typeof r.existingEntryUuid === "string" && r.existingEntryUuid.length > 0) {
            existing = db.entries.find(e => e.uniqueID === r.existingEntryUuid);
            if (!existing || isInRecycleBin(db, existing.groupUuid)) {
                failWith("PASSKEY_NOT_FOUND", "the entry to add the passkey to was not found");
            }
            if (existing.passkey) failWith("PASSKEY_INVALID_ARGUMENT", "the entry already has a passkey");
        }

        const credentialId = randomBytes(32);
        const key = newKeyPair();
        const stored: StoredPasskey = {
            credentialId,
            privateKeyPem: key.privateKeyPem,
            rpId: r.rpId,
            userHandle,
            userName: typeof r.userName === "string" ? r.userName : "",
            createdAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z")
        };

        let entry: MockEntry;
        if (existing) {
            // A history backup of the entry as it was, then the passkey, the Passkey tag and "passkey" in the
            // authentication methods. The user name, the password and the other fields are left as they are.
            const { history: _earlier, ...before } = existing;
            existing.history = [...(existing.history ?? []), { ...before, fields: before.fields.map(f => ({ ...f })) }];
            existing.passkey = stored;
            existing.authenticationMethods = [...new Set([...(existing.authenticationMethods ?? ["password"]), "passkey"])];
            existing.tags = [...new Set([...(existing.tags ?? []), "Passkey"])];
            entry = existing;
        } else {
            // Kee's default configuration for a passkey entry: the Passkey tag and the URL are the
            // server's, and the entry is never filled or submitted (passkeys-protocol.md, Storage format).
            // The entry goes into the requested group, or the root when that group is unknown or recycled.
            entry = {
                uniqueID: randomBytes(16).toString("hex"),
                title: typeof r.rpName === "string" && r.rpName.length > 0 ? `${r.rpName} (Passkey)` : `${r.rpId} (Passkey)`,
                urls: [`https://${r.rpId}`],
                behaviour: "NeverAutoFillNeverAutoSubmit",
                authenticationMethods: ["passkey"],
                tags: ["Passkey"],
                groupUuid: usableParentGroup(db, r.parentGroupUuid),
                fields: [defaultLoginFields(stored.userName, "")[0]],
                dbFileName: db.fileName,
                passkey: stored
            };
            db.entries.push(entry);
        }

        // A conditional create has UP unset (the server's rule for mediation "conditional"); a modal create has it set.
        const authData = attestedAuthData(
            sha256(Buffer.from(r.rpId, "utf8")),
            (conditional ? 0 : FLAG_UP) | FLAG_AT | FLAG_BE | FLAG_BS,
            credentialId,
            key.x,
            key.y
        );
        const corruption = this.takeCorruption(CREATE_CORRUPTIONS);
        if (corruption === "rpIdHash") authData[0] ^= 0x01;
        if (corruption === "uv") authData[32] |= FLAG_UV;
        if (corruption === "aaguid") authData[37] ^= 0x01;

        const attestationObject = cborEncode(
            new CborMap([
                ["fmt", "none"],
                ["attStmt", new CborMap([])],
                ["authData", authData]
            ])
        );
        return {
            credentialId: b64u(credentialId),
            attestationObject: b64u(attestationObject),
            entryUuid: entry.uniqueID,
            dbFileName: db.fileName
        };
    }

    // RemovePasskey (F5, the server's rules from the extension's contract). The request is checked in the same
    // order as the other methods: the database, the request id (replay), then the arguments. mode "passkey"
    // deletes the passkey and its tag, and "passkey" is taken out of the entry's authentication methods (an
    // entry left with none gets "password", as a new entry does). mode "entry" moves a passkey-only entry to the
    // recycle bin, which is refused with PASSKEY_INVALID_ARGUMENT when the database has none. The passkey stays
    // stored in the recycled entry, but a recycled entry takes no part in FindPasskeys or GetPasskeyAssertion.
    private remove(request: unknown, databases: MockDatabase[], now: number): Record<string, unknown> {
        const r = objectOf(request);
        if (!this.databasesOpen) failWith("PASSKEY_DB_LOCKED", "the database is locked");
        const db = this.selectOrNotFound(r.dbFileName, databases);
        this.checkRequestId(r.requestId, now);
        const credentialId = strictBytes(r.credentialId, CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX, "credentialId");
        if (r.mode !== "passkey" && r.mode !== "entry") invalid("mode");
        if (!this.canCreate) failWith("PASSKEY_DB_NOT_WRITABLE", "the database is read-only");
        const entry = db.entries.find(e => e.uniqueID === r.entryUuid);
        if (!entry || !entry.passkey || isInRecycleBin(db, entry.groupUuid) || !entry.passkey.credentialId.equals(credentialId)) {
            failWith("PASSKEY_NOT_FOUND", "no matching passkey in that database");
        }
        if (r.mode === "entry") {
            const passkeyOnly = entry.authenticationMethods?.length === 1 && entry.authenticationMethods[0] === "passkey";
            if (!passkeyOnly) invalid("mode");
            const bin = db.groups?.find(g => g.recycleBin);
            if (!bin) failWith("PASSKEY_INVALID_ARGUMENT", "the recycle bin is turned off");
            entry.groupUuid = bin.uniqueID;
            return {};
        }
        delete entry.passkey;
        const rest = (entry.authenticationMethods ?? ["password"]).filter(m => m !== "passkey");
        entry.authenticationMethods = rest.length > 0 ? rest : ["password"];
        entry.tags = (entry.tags ?? []).filter(t => t !== "Passkey");
        return {};
    }

    // SignalPasskeys (F6): the server's rules. Strict per kind (a member that does not apply is refused), a fresh
    // request id, and the same origin and RP ID checks. The reply is an empty object whatever the effect. The
    // effects: unknownCredential hides the passkey with that id; allAcceptedCredentials hides or shows the user's
    // passkeys for the RP ID by the accepted list; currentUserDetails sets the user name of the user's passkeys.
    private signal(request: unknown, databases: MockDatabase[], now: number): Record<string, unknown> {
        const r = objectOf(request);
        const kind = typeof r.kind === "string" && Object.prototype.hasOwnProperty.call(SIGNAL_MEMBERS, r.kind) ? r.kind : null;
        if (kind === null) invalid("kind");
        const spec = SIGNAL_MEMBERS[kind];
        const names = spec.map(([name]) => name);
        if (Object.keys(r).some(key => ![...SIGNAL_COMMON, ...names].includes(key))) invalid("member");
        for (const [name, required] of spec) {
            if (required && (r[name] === undefined || r[name] === null)) invalid(name);
        }
        this.checkRequestId(r.requestId, now);
        validateOriginAndRpId(r.origin, r.rpId);
        const passkeysOfRp = this.searchedDatabases(null, databases).flatMap(db => db.entries.map(e => e.passkey).filter(pk => pk && pk.rpId === r.rpId));
        if (kind === "unknownCredential") {
            const credentialId = strictBytes(r.credentialId, CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX, "credentialId");
            for (const pk of passkeysOfRp) if (pk && pk.credentialId.equals(credentialId)) pk.unknownToSite = true;
            return {};
        }
        const userHandle = strictBytes(r.userHandle, 1, USER_HANDLE_MAX, "userHandle");
        const ofUser = passkeysOfRp.filter(pk => pk && pk.userHandle.equals(userHandle));
        if (kind === "allAcceptedCredentials") {
            if (!Array.isArray(r.acceptedCredentialIds) || r.acceptedCredentialIds.length > SIGNAL_IDS_MAX) invalid("acceptedCredentialIds");
            const accepted = r.acceptedCredentialIds.map((v: unknown) => strictBytes(v, CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX, "acceptedCredentialIds"));
            for (const pk of ofUser) if (pk) pk.unknownToSite = !accepted.some((id: Buffer) => id.equals(pk.credentialId));
            return {};
        }
        const name = r.name;
        if (typeof name !== "string" || name.length === 0 || Buffer.byteLength(name, "utf8") > SIGNAL_TEXT_MAX_BYTES) invalid("name");
        checkText(r.displayName, "displayName");
        for (const pk of ofUser) if (pk) pk.userName = name;
        return {};
    }

    private assertion(request: unknown, databases: MockDatabase[], now: number): Record<string, unknown> {
        const r = objectOf(request);
        const db = this.selectOrNotFound(r.dbFileName, databases);
        this.checkRequestId(r.requestId, now);
        const credentialId = strictBytes(r.credentialId, CREDENTIAL_ID_MIN, CREDENTIAL_ID_MAX, "credentialId");
        strictBytes(r.challenge, 1, CHALLENGE_MAX, "challenge");
        validateOriginAndRpId(r.origin, r.rpId);
        if (!clientDataMatches(r.clientDataJson, "webauthn.get", r.challenge, r.origin)) {
            failWith("PASSKEY_CLIENTDATA_MISMATCH", "clientDataJson does not match the request");
        }
        checkUv(r.uv);
        if (r.uv === "required") failWith("PASSKEY_UV_UNAVAILABLE", "user verification is not available");

        // Every refusal below is the same code, so the reply does not show which check failed (10.2).
        const entry = db.entries.find(e => e.uniqueID === r.entryUuid);
        const pk = entry?.passkey;
        if (
            !entry ||
            !pk ||
            !eligible(entry, now) ||
            isInRecycleBin(db, entry.groupUuid) ||
            pk.rpId !== r.rpId ||
            pk.unknownToSite ||
            !pk.credentialId.equals(credentialId)
        ) {
            failWith("PASSKEY_NOT_FOUND", "no matching passkey in that database");
        }

        // UP always, UV never, counter 0. BE and BS are set for a stored passkey (its flags are not modelled).
        const authData = Buffer.concat([sha256(Buffer.from(r.rpId, "utf8")), Buffer.from([FLAG_UP | FLAG_BE | FLAG_BS]), Buffer.alloc(4)]);
        const corruption = this.takeCorruption(GET_CORRUPTIONS);
        if (corruption === "rpIdHash") authData[0] ^= 0x01;
        if (corruption === "uv") authData[32] |= FLAG_UV;

        const clientDataHash = sha256(Buffer.from(r.clientDataJson, "utf8"));
        let signature = sign("sha256", Buffer.concat([authData, clientDataHash]), {
            key: pk.privateKeyPem,
            dsaEncoding: "der"
        });
        // The low bit of the last byte of r: the length and sign stay as they are, so the DER shape is kept.
        if (corruption === "signature") signature[4 + signature[3] - 1] ^= 0x01;
        if (corruption === "signatureShape") signature = signature.subarray(0, signature.length - 1);
        const credentialPublicKey = cosePublicKeyOf(pk.privateKeyPem);
        if (corruption === "publicKey") credentialPublicKey[10] ^= 0x01; // the first byte of x

        return withoutNulls({
            credentialId: b64u(pk.credentialId),
            authenticatorData: b64u(authData),
            signature: b64u(signature),
            userHandle: r.includeUserHandle === true ? b64u(pk.userHandle) : null,
            credentialPublicKey: b64u(credentialPublicKey)
        });
    }
}
