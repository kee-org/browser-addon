<template>
    <div v-if="rows.length > 0" id="siteEntries" class="pb-2">
        <v-divider class="mt-2" />
        <v-list-subheader class="text-center" style="justify-content: center">
            {{ $i18n("entries_for_this_site") }}
        </v-list-subheader>
        <Entry v-for="entry of rows" :key="entry.uuid" :entrySummary="entry" />
    </div>
</template>

<script lang="ts">
import { mapState } from "pinia";
import Entry from "./Entry.vue";
import useStore from "../../store";
import { EntrySummary } from "../../common/model/EntrySummary";
import { siteEntryDetails } from "../siteEntryDetails";
import { siteEntriesSectionEntries } from "../siteEntriesSection";
import { KeeLog } from "../../common/Logger";
import { configManager } from "../../common/ConfigManager";

// Lists the saved entries for the tab the popup was opened on when no login form was detected
// there. This component reads the store itself (rather than App.vue) so the rest of the popup is
// not re-rendered when search terms or databases change: a dependency on them in App.vue made
// expanded search result cards intermittently fail to show their details in the e2e suite.
export default {
    components: { Entry },
    // True while the save or save-where view replaces the search panel
    props: { saveViewVisible: { type: Boolean, default: false } },
    data: () => ({
        // URL of the tab the popup was opened on. Empty until looked up.
        tabUrl: ""
    }),
    computed: {
        ...mapState(useStore, ["connected", "showMatchedLogins", "currentSearchTerm", "KeePassDatabases"]),
        // Entry.vue shows details once fullDetails is set. Details arrive from the background
        // after the user expands an entry, so they are merged in here.
        rows: function () {
            const entries = siteEntriesSectionEntries({
                expiredEntriesMode: configManager.current.expiredEntriesMode,
                connected: this.connected,
                loginsFound: this.showMatchedLogins,
                currentSearchTerm: this.currentSearchTerm,
                saveViewVisible: this.saveViewVisible,
                tabUrl: this.tabUrl,
                databases: this.KeePassDatabases
            }) as EntrySummary[];
            return entries.map(e => ({
                ...e,
                fullDetails: siteEntryDetails(e.uuid) ?? e.fullDetails
            }));
        }
    },
    async mounted() {
        try {
            const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
            this.tabUrl = tab?.url ?? "";
        } catch (e) {
            KeeLog.warn("Could not read the current tab URL: " + e);
        }
    }
};
</script>
