import { createServer, type Server } from "http";

// A localhost test site for the passkey scenarios. It is an http://localhost origin, which is a
// potentially trustworthy origin, so the RP ID "localhost" needs no certificate. Kee's passkey scripts
// are registered for http://localhost and http://*.localhost (PASSKEY_MATCHES).
//
// The page calls navigator.credentials.create and get with the options a test gives (window.runCreate
// and window.runGet), and then checks the result with its own code, independent of the extension:
// the WebAuthn structures are parsed here (CBOR, authenticator data, DER), the COSE key is imported
// with WebCrypto, and the assertion signature is verified with the public key from the registration.
// The outcome is returned and kept in window.__result as { resolved, ok, reasons, ... }.
//
// Each test uses its own hostname (for example t1.localhost), so the extension's per-origin limits
// start fresh in each test.
//
// /login is a sign-in form (F4): Kee fills it from an entry for this origin, then a test upgrades that entry with a
// conditional create. /conditional is a sign-in page (F3): it has a username field with autocomplete "username webauthn" and starts a
// conditional get on load, with the options given in the ?spec= query (JSON). The public keys of the registrations
// made on the same origin are kept in sessionStorage, so the page can check an assertion made for a passkey that a
// previous page of the tab registered.

export interface PasskeySite {
    // The site's port. Use siteOrigin() for the origin of a host name on this port.
    readonly port: number;
    // An origin on this site, for example http://t1.localhost:41234.
    origin(host?: string): string;
    close(): Promise<void>;
}

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Passkey test site</title>
</head>
<body>
<h1>Passkey test site</h1>
<p id="status">idle</p>
<script>
(function () {
    "use strict";
    var keys = Object.create(null);

    function fromB64u(text) {
        var pad = text.length % 4 ? "====".slice(text.length % 4) : "";
        var bin = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
        var out = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function toB64u(bytes) {
        var bin = "";
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
    }
    function concat(a, b) {
        var out = new Uint8Array(a.length + b.length);
        out.set(a, 0);
        out.set(b, a.length);
        return out;
    }
    function equal(a, b) {
        if (a.length !== b.length) return false;
        for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
    }
    async function sha256(bytes) {
        return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    }

    // A small CBOR decoder: unsigned and negative integers, byte and text strings, arrays and maps.
    function cborDecode(bytes) {
        var pos = 0;
        function length(info) {
            if (info < 24) return info;
            if (info === 24) return bytes[pos++];
            if (info === 25) { var a = (bytes[pos] << 8) | bytes[pos + 1]; pos += 2; return a; }
            if (info === 26) {
                var b = ((bytes[pos] << 24) >>> 0) + (bytes[pos + 1] << 16) + (bytes[pos + 2] << 8) + bytes[pos + 3];
                pos += 4;
                return b;
            }
            throw new Error("unsupported CBOR length");
        }
        function read() {
            var first = bytes[pos++];
            var major = first >> 5;
            var n = length(first & 31);
            if (major === 0) return n;
            if (major === 1) return -1 - n;
            if (major === 2) { var raw = bytes.slice(pos, pos + n); pos += n; return raw; }
            if (major === 3) { var text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(pos, pos + n)); pos += n; return text; }
            if (major === 4) { var list = []; for (var i = 0; i < n; i++) list.push(read()); return list; }
            if (major === 5) {
                var map = new Map();
                for (var j = 0; j < n; j++) { var key = read(); map.set(key, read()); }
                return map;
            }
            throw new Error("unsupported CBOR major type " + major);
        }
        var value = read();
        if (pos !== bytes.length) throw new Error("trailing CBOR data");
        return value;
    }

    // authenticatorData (WebAuthn 6.1): rpIdHash, flags, counter and, when AT is set, the credential.
    function parseAuthData(bytes) {
        if (bytes.length < 37) throw new Error("authenticatorData too short");
        var flags = bytes[32];
        var out = { rpIdHash: bytes.slice(0, 32), flags: flags, counter: (bytes[33] << 24 | bytes[34] << 16 | bytes[35] << 8 | bytes[36]) >>> 0, attested: null };
        if (flags & 0x40) {
            var idLength = (bytes[53] << 8) | bytes[54];
            out.attested = {
                aaguid: bytes.slice(37, 53),
                credentialId: bytes.slice(55, 55 + idLength),
                cose: cborDecode(bytes.slice(55 + idLength))
            };
        }
        return out;
    }

    // A DER ECDSA signature to the raw r || s form WebCrypto takes (IEEE P1363).
    function derToRaw(der) {
        if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error("signature is not a DER sequence");
        var p = 2;
        function integer() {
            if (der[p] !== 0x02) throw new Error("signature integer missing");
            var len = der[p + 1];
            var v = der.slice(p + 2, p + 2 + len);
            p += 2 + len;
            while (v.length > 32 && v[0] === 0) v = v.slice(1);
            if (v.length > 32) throw new Error("signature integer too long");
            var out = new Uint8Array(32);
            out.set(v, 32 - v.length);
            return out;
        }
        var r = integer();
        var s = integer();
        if (p !== der.length) throw new Error("trailing signature data");
        return concat(r, s);
    }

    function clientDataOf(buffer, type, challenge, reasons) {
        var cd = JSON.parse(new TextDecoder().decode(buffer));
        if (cd.type !== type) reasons.push("clientDataJSON type is " + cd.type);
        if (cd.challenge !== challenge) reasons.push("clientDataJSON challenge differs");
        if (cd.origin !== location.origin) reasons.push("clientDataJSON origin is " + cd.origin);
        if (cd.crossOrigin !== false) reasons.push("clientDataJSON crossOrigin is not false");
        return cd;
    }

    // The registration's public key, kept for the conditional page of the same tab (see the top of this file).
    async function rememberKey(id, key) {
        var saved = JSON.parse(sessionStorage.getItem("keeTestKeys") || "{}");
        saved[id] = await crypto.subtle.exportKey("jwk", key);
        sessionStorage.setItem("keeTestKeys", JSON.stringify(saved));
    }
    window.restoreKeys = async function () {
        var saved = JSON.parse(sessionStorage.getItem("keeTestKeys") || "{}");
        for (var id in saved) {
            keys[id] = await crypto.subtle.importKey("jwk", saved[id], { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
        }
    };

    async function verifyCreate(cred, spec, reasons) {
        if (!(cred instanceof PublicKeyCredential)) reasons.push("not a PublicKeyCredential");
        if (cred.type !== "public-key") reasons.push("type is " + cred.type);
        clientDataOf(cred.response.clientDataJSON, "webauthn.create", spec.challenge, reasons);
        var att = cborDecode(new Uint8Array(cred.response.attestationObject));
        if (att.get("fmt") !== "none") reasons.push("attestation format is not none");
        if (att.get("attStmt").size !== 0) reasons.push("attestation statement is not empty");
        var ad = parseAuthData(att.get("authData"));
        if (!equal(ad.rpIdHash, await sha256(new TextEncoder().encode(spec.rp.id)))) reasons.push("rpIdHash differs");
        // A conditional create (F4) has UP unset; every other create has it set.
        var upWanted = spec.mediation !== "conditional";
        if (!!(ad.flags & 0x01) !== upWanted) reasons.push(upWanted ? "UP is not set" : "UP is set on a conditional create");
        if (ad.flags & 0x04) reasons.push("UV is set");
        if (!(ad.flags & 0x40)) reasons.push("AT is not set");
        if (ad.counter !== 0) reasons.push("counter is not 0");
        if (!ad.attested) { reasons.push("no attested credential data"); return null; }
        if (ad.attested.aaguid.some(function (b) { return b !== 0; })) reasons.push("AAGUID is not zero");
        var rawId = new Uint8Array(cred.rawId);
        if (!equal(ad.attested.credentialId, rawId)) reasons.push("credential id in authData differs from rawId");
        if (cred.id !== toB64u(rawId)) reasons.push("id is not the base64url of rawId");
        var cose = ad.attested.cose;
        if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) reasons.push("COSE key is not ES256 P-256");
        var x = cose.get(-2), y = cose.get(-3);
        if (!x || !y || x.length !== 32 || y.length !== 32) { reasons.push("COSE key coordinates are not 32 bytes"); return null; }
        var key = await crypto.subtle.importKey(
            "jwk", { kty: "EC", crv: "P-256", x: toB64u(x), y: toB64u(y), ext: true },
            { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
        var spkiFromCose = new Uint8Array(await crypto.subtle.exportKey("spki", key));
        if (!equal(spkiFromCose, new Uint8Array(cred.response.getPublicKey()))) reasons.push("getPublicKey differs from the COSE key");
        if (cred.response.getPublicKeyAlgorithm() !== -7) reasons.push("getPublicKeyAlgorithm is not -7");
        keys[cred.id] = key;
        await rememberKey(cred.id, key);
        return { id: cred.id, rawId: rawId };
    }

    async function verifyGet(cred, spec, reasons) {
        if (!(cred instanceof PublicKeyCredential)) reasons.push("not a PublicKeyCredential");
        clientDataOf(cred.response.clientDataJSON, "webauthn.get", spec.challenge, reasons);
        var authBytes = new Uint8Array(cred.response.authenticatorData);
        var ad = parseAuthData(authBytes);
        if (!equal(ad.rpIdHash, await sha256(new TextEncoder().encode(spec.rpId)))) reasons.push("rpIdHash differs");
        if (!(ad.flags & 0x01)) reasons.push("UP is not set");
        if (ad.flags & 0x04) reasons.push("UV is set");
        if (ad.flags & 0x40) reasons.push("AT is set on an assertion");
        if (ad.counter !== 0) reasons.push("counter is not 0");
        var key = keys[cred.id];
        if (!key) { reasons.push("no public key from the registration for this credential"); return; }
        var signed = concat(authBytes, await sha256(new Uint8Array(cred.response.clientDataJSON)));
        var raw;
        try {
            raw = derToRaw(new Uint8Array(cred.response.signature));
        } catch (e) {
            reasons.push(String(e.message));
            return;
        }
        if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, signed))) {
            reasons.push("signature does not verify with the registered key");
        }
        if (spec.expectUserHandle !== undefined) {
            var handle = cred.response.userHandle ? toB64u(new Uint8Array(cred.response.userHandle)) : null;
            if (handle !== spec.expectUserHandle) reasons.push("userHandle differs");
        }
    }

    function finish(result) {
        window.__result = result;
        return result;
    }

    // An AbortSignal that fires after spec.abortAfterMs, so a call the browser leaves waiting still ends.
    function abortSignal(spec) {
        if (!spec.abortAfterMs) return undefined;
        var controller = new AbortController();
        setTimeout(function () { controller.abort(); }, spec.abortAfterMs);
        return controller.signal;
    }

    window.runCreate = async function (spec) {
        var publicKey = {
            challenge: fromB64u(spec.challenge),
            rp: spec.rp,
            user: { id: fromB64u(spec.user.id), name: spec.user.name, displayName: spec.user.displayName },
            pubKeyCredParams: spec.pubKeyCredParams || [{ type: "public-key", alg: -7 }],
            timeout: spec.timeout || 20000
        };
        if (spec.excludeCredentials) {
            publicKey.excludeCredentials = spec.excludeCredentials.map(function (id) { return { type: "public-key", id: fromB64u(id) }; });
        }
        if (spec.authenticatorSelection) publicKey.authenticatorSelection = spec.authenticatorSelection;
        if (spec.attestation) publicKey.attestation = spec.attestation;
        if (spec.authenticatorAttachment) publicKey.authenticatorSelection = Object.assign({}, publicKey.authenticatorSelection, { authenticatorAttachment: spec.authenticatorAttachment });
        var cred;
        try {
            // mediation is an option of the call (F4: "conditional" for an automatic upgrade), not of publicKey.
            var createOptions = { publicKey: publicKey, signal: abortSignal(spec) };
            if (spec.mediation) createOptions.mediation = spec.mediation;
            cred = await navigator.credentials.create(createOptions);
        } catch (e) {
            return finish({ resolved: false, ok: false, name: e.name, message: String(e.message), reasons: [] });
        }
        var reasons = [];
        var verified = null;
        try {
            verified = await verifyCreate(cred, spec, reasons);
        } catch (e) {
            reasons.push("verification threw: " + String(e.message));
        }
        return finish({
            resolved: true,
            ok: reasons.length === 0,
            name: null,
            reasons: reasons,
            type: cred.type,
            id: cred.id,
            rawId: verified ? toB64u(verified.rawId) : null,
            ownKeys: Object.keys(cred).length,
            hasToJSON: typeof cred.toJSON === "function",
            clientExtensionResults: cred.getClientExtensionResults()
        });
    };

    window.runGet = async function (spec) {
        var publicKey = {
            challenge: fromB64u(spec.challenge),
            rpId: spec.rpId,
            timeout: spec.timeout || 20000
        };
        if (spec.allowCredentials) {
            publicKey.allowCredentials = spec.allowCredentials.map(function (id) { return { type: "public-key", id: fromB64u(id) }; });
        }
        if (spec.userVerification) publicKey.userVerification = spec.userVerification;
        var cred;
        try {
            // mediation and signal are options of the call, not of the publicKey options.
            var options = { publicKey: publicKey, signal: abortSignal(spec) };
            if (spec.mediation) options.mediation = spec.mediation;
            cred = await navigator.credentials.get(options);
        } catch (e) {
            return finish({ resolved: false, ok: false, name: e.name, message: String(e.message), reasons: [] });
        }
        var reasons = [];
        try {
            await verifyGet(cred, spec, reasons);
        } catch (e) {
            reasons.push("verification threw: " + String(e.message));
        }
        return finish({
            resolved: true,
            ok: reasons.length === 0,
            name: null,
            reasons: reasons,
            type: cred.type,
            id: cred.id,
            instanceOfPublicKeyCredential: cred instanceof PublicKeyCredential,
            ownKeys: Object.keys(cred).length,
            hasToJSON: typeof cred.toJSON === "function"
        });
    };

    // The browser's own answers for the capability checks, which Kee must leave alone.
    window.capabilities = async function () {
        return {
            platform: await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
            conditional: await PublicKeyCredential.isConditionalMediationAvailable()
        };
    };
    // The three static signal methods (F6). window.signal calls one with the options a test gives and reports
    // whether the browser's promise resolved with undefined, or the name of the error it rejected or threw with.
    window.signal = async function (method, options) {
        try {
            var value = await PublicKeyCredential[method](options);
            return { resolved: true, isUndefined: value === undefined };
        } catch (e) {
            return { resolved: false, name: e.name };
        }
    };
    // Which of the three signal methods the browser has (true or false for each, in the order of the names).
    window.signalSupport = function () {
        return ["signalUnknownCredential", "signalAllAcceptedCredentials", "signalCurrentUserDetails"].map(function (m) {
            return typeof PublicKeyCredential[m] === "function";
        });
    };
    // F8: the browser's capability record. It reports whether the method exists, and then the record's own values
    // (or the name of the error it rejected with).
    window.capabilityRecord = async function () {
        if (typeof PublicKeyCredential.getClientCapabilities !== "function") return { supported: false };
        try {
            var record = await PublicKeyCredential.getClientCapabilities();
            var values = {};
            Object.keys(record).forEach(function (key) {
                values[key] = record[key];
            });
            return { supported: true, record: values };
        } catch (e) {
            return { supported: true, rejected: e.name };
        }
    };
    document.getElementById("status").textContent = "ready";
})();
</script>
</body>
</html>
`;

// The conditional sign-in page (F3): the username field and the call that starts on load (see the top of this file).
// The F4 sign-in form: a username and a password field, and no script of the page's own.
const LOGIN_TAIL = `<form id="login-form">
<label>Email <input id="user" name="username" autocomplete="username"></label>
<label>Password <input id="pass" name="password" type="password" autocomplete="current-password"></label>
</form>
`;

const CONDITIONAL_TAIL = `<input id="user" name="username" autocomplete="username webauthn">
<script>
(async function () {
    var spec = JSON.parse(new URLSearchParams(location.search).get("spec") || "{}");
    await window.restoreKeys();
    // Kee only answers a page that is visible and focused (a background tab is left to the browser): wait for that first.
    while (!(document.visibilityState === "visible" && document.hasFocus())) {
        await new Promise(function (resolve) { setTimeout(resolve, 100); });
    }
    window.runGet(Object.assign({}, spec, { mediation: "conditional" }));
})();
</script>
`;

export async function startPasskeySite(): Promise<PasskeySite> {
    const server: Server = createServer((req, res) => {
        const path = (req.url ?? "/").split("?")[0];
        if (req.method === "GET" && path === "/") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(PAGE);
            return;
        }
        if (req.method === "GET" && path === "/login") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(PAGE.replace("</body>", LOGIN_TAIL + "</body>"));
            return;
        }
        if (req.method === "GET" && path === "/conditional") {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            res.end(PAGE.replace("</body>", CONDITIONAL_TAIL + "</body>"));
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
        port,
        origin: (host = "localhost") => `http://${host}:${port}`,
        close: () =>
            new Promise<void>(resolve => {
                server.close(() => resolve());
                server.closeAllConnections();
            })
    };
}
