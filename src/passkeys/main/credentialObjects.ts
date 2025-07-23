// Builds the credential objects the wrapper resolves with (PASSKEYS_PLAN 12.4). Native credential objects
// cannot be constructed from script, so these are ordinary objects whose prototype chain runs through
// intermediate prototypes to the real PublicKeyCredential and response prototypes. Their state lives in a
// module-private WeakMap, so they have no own properties. Accessors mirror WebIDL attributes; methods are
// writable and configurable like the native ones. Nothing here touches the page or the extension.
import { base64urlDecode } from "../base64url";
import type { AssertedFields, CreatedFields } from "../messages";
import type { Intrinsics } from "./intrinsics";

export interface NativeCredentialClasses {
    PublicKeyCredential: any;
    AuthenticatorAttestationResponse: any;
    AuthenticatorAssertionResponse: any;
}

export interface CredentialFactory {
    created(fields: CreatedFields): object;
    asserted(fields: AssertedFields): object;
}

const ATTACHMENT = "platform";
const TRANSPORTS = ["internal"];
const MAX_BYTES = 1 << 20;

// Fresh ArrayBuffer in this realm with a copy of the bytes (never shared between credentials).
function bufferOf(I: Intrinsics, bytes: Uint8Array): ArrayBuffer {
    const buffer = new I.ArrayBuffer(bytes.length);
    const view = new I.Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i++) view[i] = bytes[i];
    return buffer;
}

function decoded(text: string): Uint8Array {
    const bytes = base64urlDecode(text, 0, MAX_BYTES);
    if (bytes === null) throw new Error("invalid base64url field");
    return bytes;
}

export function createCredentialFactory(I: Intrinsics, classes: NativeCredentialClasses): CredentialFactory {
    const store = I.newWeakMap();
    const credProto = I.create(classes.PublicKeyCredential.prototype);
    const attProto = I.create(classes.AuthenticatorAttestationResponse.prototype);
    const asrProto = I.create(classes.AuthenticatorAssertionResponse.prototype);

    // Accessor for a WebIDL attribute. A receiver that is not one of ours gets the native error.
    function attribute(kind: string, key: string) {
        return {
            get() {
                const rec = I.weakMapGet(store, this) as any;
                if (!rec || rec.kind !== kind) throw new I.TypeError("Illegal invocation");
                return rec[key];
            },
            set: undefined,
            enumerable: true,
            configurable: true
        };
    }

    // Data property holding a method, with WebIDL-like attributes.
    function method(fn: (rec: any) => unknown, kind: string) {
        return {
            value(this: unknown) {
                const rec = I.weakMapGet(store, this) as any;
                if (!rec || rec.kind !== kind) throw new I.TypeError("Illegal invocation");
                return fn(rec);
            },
            writable: true,
            enumerable: true,
            configurable: true
        };
    }

    const defineData = (target: object, key: string, desc: PropertyDescriptor) => I.defineProperty(target, key, desc);

    for (const key of ["id", "rawId", "type", "authenticatorAttachment", "response"]) {
        I.defineProperty(credProto, key, attribute("credential", key));
    }
    defineData(credProto, "getClientExtensionResults", method(rec => (rec.credProps ? { credProps: { rk: true } } : {}), "credential"));
    if (typeof classes.PublicKeyCredential.prototype.toJSON === "function") {
        defineData(credProto, "toJSON", method(rec => rec.json, "credential"));
    }
    for (const key of ["clientDataJSON", "attestationObject"]) I.defineProperty(attProto, key, attribute("attestation", key));
    defineData(attProto, "getTransports", method(() => [...TRANSPORTS], "attestation"));
    defineData(attProto, "getAuthenticatorData", method(rec => bufferOf(I, rec.authenticatorBytes), "attestation"));
    defineData(attProto, "getPublicKey", method(rec => bufferOf(I, rec.publicKeyBytes), "attestation"));
    defineData(attProto, "getPublicKeyAlgorithm", method(() => -7, "attestation"));
    for (const key of ["clientDataJSON", "authenticatorData", "signature", "userHandle"]) {
        I.defineProperty(asrProto, key, attribute("assertion", key));
    }

    function makeCredential(proto: object, fields: { id: string; rawId: string; response: object; credProps: boolean; json: unknown }) {
        const cred = I.create(proto);
        I.weakMapSet(store, cred, {
            kind: "credential",
            id: fields.id,
            rawId: bufferOf(I, decoded(fields.rawId)),
            response: fields.response,
            authenticatorAttachment: ATTACHMENT,
            type: "public-key",
            credProps: fields.credProps,
            json: fields.json
        });
        return cred;
    }

    return {
        created(fields) {
            const response = I.create(attProto);
            const clientDataJSON = decoded(fields.clientDataJSON);
            I.weakMapSet(store, response, {
                kind: "attestation",
                clientDataJSON: bufferOf(I, clientDataJSON),
                attestationObject: bufferOf(I, decoded(fields.attestationObject)),
                authenticatorBytes: decoded(fields.authenticatorData),
                publicKeyBytes: decoded(fields.publicKey)
            });
            const json = {
                id: fields.id,
                rawId: fields.rawId,
                type: "public-key",
                authenticatorAttachment: ATTACHMENT,
                response: {
                    clientDataJSON: fields.clientDataJSON,
                    attestationObject: fields.attestationObject,
                    authenticatorData: fields.authenticatorData,
                    publicKey: fields.publicKey,
                    publicKeyAlgorithm: -7,
                    transports: [...TRANSPORTS]
                },
                clientExtensionResults: fields.credProps ? { credProps: { rk: true } } : {}
            };
            return makeCredential(credProto, { id: fields.id, rawId: fields.rawId, response, credProps: fields.credProps !== null, json });
        },
        asserted(fields) {
            const response = I.create(asrProto);
            I.weakMapSet(store, response, {
                kind: "assertion",
                clientDataJSON: bufferOf(I, decoded(fields.clientDataJSON)),
                authenticatorData: bufferOf(I, decoded(fields.authenticatorData)),
                signature: bufferOf(I, decoded(fields.signature)),
                userHandle: fields.userHandle === null ? null : bufferOf(I, decoded(fields.userHandle))
            });
            const json: Record<string, unknown> = {
                id: fields.id,
                rawId: fields.rawId,
                type: "public-key",
                authenticatorAttachment: ATTACHMENT,
                response: {
                    clientDataJSON: fields.clientDataJSON,
                    authenticatorData: fields.authenticatorData,
                    signature: fields.signature
                },
                clientExtensionResults: {}
            };
            if (fields.userHandle !== null) (json.response as Record<string, unknown>).userHandle = fields.userHandle;
            return makeCredential(credProto, { id: fields.id, rawId: fields.rawId, response, credProps: false, json });
        }
    };
}
