// Passkey signals (F6, the WebAuthn Signal API). A page reports that a credential is unknown, that the accepted
// credentials of a user changed, or that a user's name changed. The background checks the sender and the RP ID,
// applies the rate limit, and sends SignalPasskeys to every admitted passkey session, each with its own request id.
// No UI, no prompt and no reply to the page. A signal has no state and does not touch a create or get request.
import { base64urlEncode } from "../../passkeys/base64url";
import type { SignalMessage } from "../../passkeys/messages";
import { validateRpId, type PublicSuffixLookup } from "../../passkeys/rpId";
import type { SignalPasskeysRequest } from "../../common/model/PasskeyDTOs";
import { signalPasskeysRpc, type RpcSend, type SessionLike } from "./passkeyRpc";
import { originOfSender, type SenderLike } from "./senderContext";
import { SignalLimiter } from "./limits";

export interface SignalEnv {
    runtimeId: string;
    now(): number;
    random(length: number): Uint8Array;
    psl: PublicSuffixLookup;
    settings(): { enabled: boolean; siteDisabled(origin: string): boolean };
    sessions(): SessionLike[];
    rpcSend: RpcSend;
    log(level: "debug" | "warn", message: string): void;
}

export type SignalHandler = (sender: SenderLike | undefined, msg: SignalMessage) => void;

// The members a signal kind carries. The server refuses any member that does not apply to the kind.
function membersOf(msg: SignalMessage): Omit<SignalPasskeysRequest, "requestId" | "rpId" | "origin"> {
    if (msg.s === "unknownCredential") return { kind: msg.s, credentialId: msg.credentialId };
    if (msg.s === "allAcceptedCredentials") return { kind: msg.s, userHandle: msg.userId, acceptedCredentialIds: msg.acceptedCredentialIds };
    const members: Omit<SignalPasskeysRequest, "requestId" | "rpId" | "origin"> = { kind: msg.s, userHandle: msg.userId, name: msg.name };
    if (msg.displayName !== undefined) members.displayName = msg.displayName;
    return members;
}

function deliver(env: SignalEnv, limiter: SignalLimiter, sender: SenderLike | undefined, msg: SignalMessage): void {
    const facts = originOfSender(sender, env.runtimeId);
    if (!facts) return;
    const settings = env.settings();
    if (!settings.enabled || settings.siteDisabled(facts.origin)) return;
    const rp = validateRpId(new URL(facts.origin), msg.rpId, env.psl);
    if (!("rpId" in rp) || !limiter.allow(facts.origin, rp.rpId, env.now())) return;
    for (const session of env.sessions()) {
        const req: SignalPasskeysRequest = { requestId: base64urlEncode(env.random(16)), rpId: rp.rpId, origin: facts.origin, ...membersOf(msg) };
        void signalPasskeysRpc(env.rpcSend, session, req).then(result => {
            if ("code" in result) env.log("debug", `passkey signal not accepted: ${result.code}`);
        });
    }
}

// Returns the handler for the bridge's signals. It never throws and never answers the page.
export function createSignalHandler(env: SignalEnv): SignalHandler {
    const limiter = new SignalLimiter();
    return (sender, msg) => {
        try {
            deliver(env, limiter, sender, msg);
        } catch {
            env.log("debug", "passkey signal dropped");
        }
    };
}
