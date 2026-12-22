<template>
    <v-sheet class="kee-passkey-panel my-2 pa-2" rounded="lg" border @click.stop>
        <div class="text-body-small font-weight-bold mb-1">{{ $i18n("passkey_panel_title") }}</div>
        <div class="text-body-small text-truncate">{{ $i18n("passkey_panel_site") }}: {{ passkey.rpId }}</div>
        <div class="text-body-small text-truncate">{{ $i18n("passkey_panel_user") }}: {{ passkey.userName }}</div>
        <div class="text-body-small text-truncate">{{ $i18n("passkey_panel_database") }}: {{ databaseName }}</div>
        <v-alert v-if="passkey.siteUnknown" type="warning" variant="tonal" density="compact" class="mt-2 text-body-small">
            {{ $i18n("passkey_site_unknown") }}
        </v-alert>
        <div class="d-flex flex-wrap ga-2 mt-2">
            <v-btn size="small" variant="text" @click.stop.prevent="openInApp">{{ $i18n("passkey_open_in_app") }}</v-btn>
            <v-btn v-if="!removed" size="small" variant="tonal" color="error" :disabled="busy"
                @click.stop.prevent="confirming = true">{{ $i18n("passkey_remove_button") }}</v-btn>
        </div>
        <v-dialog v-model="confirming" max-width="440">
            <v-card>
                <v-card-title class="text-body-medium">{{ $i18n("passkey_remove_title") }}</v-card-title>
                <v-card-text class="text-body-small">
                    {{ passkeyOnly ? $i18n("passkey_remove_only_text") : $i18n("passkey_remove_text") }}
                </v-card-text>
                <v-card-actions class="d-flex flex-wrap ga-2 justify-end">
                    <v-btn variant="text" @click.stop.prevent="confirming = false">{{ $i18n("passkey_remove_cancel") }}</v-btn>
                    <v-btn v-if="passkeyOnly" variant="tonal" color="error" :disabled="busy"
                        @click.stop.prevent="remove('passkey')">{{ $i18n("passkey_remove_button") }}</v-btn>
                    <v-btn v-if="passkeyOnly" variant="flat" color="primary" :disabled="busy"
                        @click.stop.prevent="remove('entry')">{{ $i18n("passkey_recycle_button") }}</v-btn>
                    <v-btn v-else variant="flat" color="error" :disabled="busy"
                        @click.stop.prevent="remove('passkey')">{{ $i18n("passkey_remove_button") }}</v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-sheet>
</template>

<script lang="ts">
import { Port } from "../../common/port";
import { AddonMessage } from "../../common/AddonMessage";
import { Action } from "../../common/Action";
import type { EntryPasskey } from "../../common/model/Entry";
import { announceRemoval, requestPasskeyRemoval, type RemovePasskeyMode } from "../removePasskeyFlow";

// The passkey of one entry, with the buttons that open the entry in its app and remove the passkey. The
// removal is confirmed first. The background refreshes the databases after a successful removal, so the
// entry's summary (and this panel) update, so the outcome is shown by the popup itself (announceRemoval).
export default {
    props: {
        passkey: { type: Object as () => EntryPasskey, required: true },
        entryUuid: { type: String, required: true },
        dbFileName: { type: String, required: true },
        databaseName: { type: String, default: "" },
        passkeyOnly: { type: Boolean, default: false }
    },
    data: () => ({
        confirming: false,
        busy: false,
        removed: false
    }),
    methods: {
        openInApp() {
            Port.postMessage({
                loginEditor: { uuid: this.entryUuid, DBfilename: this.dbFileName }
            } as AddonMessage);
            window.close();
        },
        async remove(mode: RemovePasskeyMode) {
            if (this.busy) return;
            this.busy = true;
            this.confirming = false;
            try {
                const answer = await requestPasskeyRemoval(
                    {
                        entryUuid: this.entryUuid,
                        dbFileName: this.dbFileName,
                        credentialId: this.passkey.credentialId,
                        mode
                    },
                    msg => Port.postMessage(msg)
                );
                announceRemoval(answer, mode);
                if (answer?.ok) this.removed = true;
            } finally {
                this.busy = false;
            }
        }
    }
};
</script>
