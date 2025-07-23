// The bridge's side of the page handshake (PASSKEYS_PLAN 7.2). Registered synchronously at script start, in the
// capture phase on window, so it sees the MAIN script's message before page listeners do. The first valid
// handshake wins. Every message tagged with HS_TAG is stopped here, whether or not it is accepted, so no page
// listener sees the transferred port.
import { base64urlDecode } from "../base64url";
import { HS_TAG, TOKEN_CHARS } from "../constants";
import { readPlainObject } from "../optionsSchema";

export interface HandshakeWindow {
    addEventListener(type: "message", listener: (event: HandshakeEvent) => void, capture: boolean): void;
}

export interface HandshakeEvent {
    source: unknown;
    origin: string;
    data: unknown;
    ports: unknown[];
    stopImmediatePropagation(): void;
}

// Returns the token when the event is a well-formed handshake from this window, else null.
export function handshakeToken(event: HandshakeEvent, self: unknown, origin: string): string | null {
    if (event.source !== self || event.origin !== origin) return null;
    const data = readPlainObject(event.data, [HS_TAG_KEY, "v", "tok"]);
    if (!data || Object.keys(data).length !== 3) return null;
    if (data[HS_TAG_KEY] !== HS_TAG || data.v !== 1) return null;
    const tok = data.tok;
    if (typeof tok !== "string" || tok.length !== TOKEN_CHARS || base64urlDecode(tok, 16, 16) === null) return null;
    if (!Array.isArray(event.ports) || event.ports.length !== 1) return null;
    return tok;
}

const HS_TAG_KEY = "$";

function isTagged(data: unknown): boolean {
    return typeof data === "object" && data !== null && (data as Record<string, unknown>)[HS_TAG_KEY] === HS_TAG;
}

// Installs the listener. onAccept receives the transferred port and the token, once.
export function installHandshake(
    win: HandshakeWindow,
    self: unknown,
    origin: string,
    onAccept: (port: unknown, tok: string) => void
): void {
    let established = false;
    win.addEventListener(
        "message",
        event => {
            if (!isTagged(event.data)) return;
            event.stopImmediatePropagation();
            if (established) return;
            const tok = handshakeToken(event, self, origin);
            if (tok === null) return;
            established = true;
            onAccept(event.ports[0], tok);
        },
        true
    );
}
