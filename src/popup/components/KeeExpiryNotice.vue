<template>
    <div v-if="items.length > 0" id="expiryNotice" class="mb-3">
        <v-alert type="warning" variant="tonal" density="compact" border="start" border-color="warning" :icon="false"
            elevation="0" role="status">
            <p class="font-weight-medium">{{ $i18n("expiry_notice_title") }}</p>
            <div v-for="item of shown" :key="item.key" class="kee-expiry-notice-row mt-2">
                <div class="kee-expiry-notice-text">
                    <span class="font-weight-medium">{{ item.title }}</span>
                    <span class="kee-expiry-notice-status">{{ item.statusText }}</span>
                </div>
                <div class="d-flex ga-2 flex-wrap">
                    <v-btn v-if="changePasswordUiEnabled && item.changeUrl" size="small" variant="text" :disabled="busyKey === item.key"
                        @click="changePassword(item)">
                        {{ $i18n("expiry_notice_change_password") }}
                    </v-btn>
                    <v-btn size="small" variant="text" @click="snooze(item)">
                        {{ $i18n("expiry_notice_ok") }}
                    </v-btn>
                </div>
            </div>
            <p v-if="moreCount > 0" class="mt-2">{{ $i18n("expiry_notice_more", String(moreCount)) }}</p>
        </v-alert>
    </div>
</template>

<script lang="ts">
import { mapState } from "pinia";
import useStore from "../../store";
import { Port } from "../../common/port";
import { configManager } from "../../common/ConfigManager";
import { KeeLog } from "../../common/Logger";
import { createTabNearTarget, getTargetTab } from "../targetTab";
import { EntrySummary } from "../../common/model/EntrySummary";
import { Entry } from "../../common/model/Entry";
import { nextLocalMidnight, pruneSnoozes, readReminderDays } from "../../common/expiry";
import { siteEntriesSectionEntries } from "../siteEntriesSection";
import { CHANGE_PASSWORD_UI_ENABLED, isHttpUrl, resolveChangePasswordTarget } from "../changePasswordFlow";
import {
    EXPIRY_NOTICE_MAX_LISTED,
    expiryNoticeItems,
    type NoticeItem
} from "../expiryNotice";

// Tells the user about entries for the current page that have expired or will expire soon. It reads
// the store itself (not App.vue), like KeeSiteEntries, so the rest of the popup does not re-render.
// Hidden in "hide" mode, where expired entries are not shown at all.
export default {
    props: {
        // The matched logins for the page (Entry models), or null when there are none.
        matchedEntries: { type: Array, default: null },
        // True while the save or save-where view replaces the search panel.
        saveViewVisible: { type: Boolean, default: false }
    },
    data: () => ({
        tabUrl: "",
        // The snoozes as the notice shows them. Updated with every snooze, and saved to configuration.
        snoozes: { ...(configManager.current.expirySnoozes ?? {}) } as Record<string, number>,
        // The entry whose Change password lookup is running.
        busyKey: "",
        changePasswordUiEnabled: CHANGE_PASSWORD_UI_ENABLED
    }),
    computed: {
        ...mapState(useStore, ["connected", "KeePassDatabases", "showMatchedLogins"]),
        // Expired and soon-to-expire entries that are not snoozed, most urgent first (see expiryNotice.ts).
        items: function (): NoticeItem[] {
            if (!this.connected || this.saveViewVisible) return [];
            const mode = configManager.current.expiredEntriesMode;
            const matched = (this.matchedEntries ?? []).map((e: Entry) => ({
                dbFileName: e.database?.fileName ?? "",
                uuid: e.uuid,
                title: e.title,
                expiryTime: e.expiryTime,
                urls: e.URLs ?? []
            }));
            const site = siteEntriesSectionEntries({
                expiredEntriesMode: mode,
                connected: this.connected,
                loginsFound: this.showMatchedLogins,
                currentSearchTerm: null,
                saveViewVisible: this.saveViewVisible,
                tabUrl: this.tabUrl,
                databases: this.KeePassDatabases
            }).map((e: EntrySummary) => ({
                dbFileName: e.dbFileName,
                uuid: e.uuid,
                title: e.title,
                expiryTime: e.expiryTime,
                urls: e.uRLs ?? []
            }));
            return expiryNoticeItems([...matched, ...site], {
                mode,
                reminderDays: readReminderDays(configManager.current.expiryReminderDays),
                snoozes: this.snoozes,
                now: Date.now()
            });
        },
        shown: function (): NoticeItem[] {
            return this.items.slice(0, EXPIRY_NOTICE_MAX_LISTED);
        },
        moreCount: function (): number {
            return Math.max(0, this.items.length - EXPIRY_NOTICE_MAX_LISTED);
        }
    },
    async mounted() {
        try {
            const tab = await getTargetTab();
            this.tabUrl = tab?.url ?? "";
        } catch (e) {
            KeeLog.warn("Could not read the current tab URL: " + e);
        }
    },
    methods: {
        // Hides the entry's notice until the next local midnight. Stored in configuration, so it also
        // stays hidden when the popup is opened again the same day.
        snooze: async function (item: NoticeItem) {
            const now = Date.now();
            const next = pruneSnoozes({ ...this.snoozes, [item.key]: nextLocalMidnight(now) }, now);
            this.snoozes = next;
            await configManager.setASAP({ expirySnoozes: next });
        },
        // The same flow as the entry's own Change password button (see Entry.vue and changePasswordFlow.ts).
        changePassword: async function (item: NoticeItem) {
            if (!item.changeUrl || this.busyKey) return;
            this.busyKey = item.key;
            try {
                const target = await resolveChangePasswordTarget(item.changeUrl, {
                    send: msg => Port.postMessage(msg)
                });
                if (isHttpUrl(target)) {
                    await createTabNearTarget({ url: target });
                    window.close();
                }
            } finally {
                this.busyKey = "";
            }
        }
    }
};
</script>

<style>
.kee-expiry-notice-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 4px 8px;
}

.kee-expiry-notice-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.kee-expiry-notice-status {
    font-size: 0.8rem;
    opacity: 0.85;
}
</style>
