// The notice of the last automatic passkey upgrade (F4). The background hands it out once, when the toolbar popup asks
// on opening (see messageHandlers.ts). Undo removes that passkey, and the password is kept.
import { ref } from "vue";
import type { AddonMessage } from "../common/AddonMessage";
import { Action } from "../common/Action";
import { announceRemoval, requestPasskeyRemoval } from "./removePasskeyFlow";

export interface UpgradeNotice {
    rpId: string;
    title: string;
    entryUuid: string;
    dbFileName: string;
    credentialId: string;
}

export const upgradeNotice = ref<UpgradeNotice | null>(null);

/** Asks the background for the notice. Nothing is sent when the port is already closed. */
export function requestUpgradeNotice(send: (msg: AddonMessage) => void): void {
    try {
        send({ action: Action.TakePasskeyUpgradeNotice } as AddonMessage);
    } catch (e) {
        // The popup is closing; the notice stays in the background until it expires.
    }
}

/** Called with every passkeyUpgradeNotice the popup receives. */
export function deliverUpgradeNotice(notice: UpgradeNotice | null | undefined): void {
    if (notice) upgradeNotice.value = notice;
}

/** Removes the passkey Kee added (mode "passkey"), then shows the outcome with the other removal notices. */
export async function undoUpgradeNotice(send: (msg: AddonMessage) => void): Promise<void> {
    const notice = upgradeNotice.value;
    if (!notice) return;
    upgradeNotice.value = null;
    const answer = await requestPasskeyRemoval(
        { entryUuid: notice.entryUuid, dbFileName: notice.dbFileName, credentialId: notice.credentialId, mode: "passkey" },
        send
    );
    announceRemoval(answer, "passkey");
}
