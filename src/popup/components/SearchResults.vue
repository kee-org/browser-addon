<template>
    <div id="searchPanel" class="pb-6 pt-0 pr-0">
        <v-divider v-show="filteredMatches && filteredMatches.length > 0" class="mt-2" />
        <v-list-subheader
v-show="filteredMatches && filteredMatches.length > 0" class="text-center"
            style="justify-content: center">
            {{ $i18n("matches_for_this_site") }}
        </v-list-subheader>
        <Entry
v-for="(match, index) of filteredMatches" :key="match.entry.uuid" :ref="setNodesA"
            :entrySummary="match.entry" :isFirstInAList="index === 0" :frame-id="frameId"
            :entry-index="match.originalIndex" :dataIndex="index" @move-next-in-list="
                nextInList(index, 'listAarray', filteredMatches.length)
            " @move-prev-in-list="
    prevInList(index, 'listAarray')
" @move-out-of-list="exitList"
@pref-entry-toggle="onPreferredEntryClick"  />

        <v-divider v-show="deduplicatedSearchResults && deduplicatedSearchResults.length > 0" class="mt-2" />
        <v-list-subheader
v-show="deduplicatedSearchResults && deduplicatedSearchResults.length > 0" class="text-center"
            style="justify-content: center">
            {{ $i18n("entries_for_other_sites") }}
        </v-list-subheader>

        <Entry
v-for="(entry, index) of deduplicatedSearchResults" :key="entry.uuid" :ref="setNodesB"
            :entrySummary="entry" :isFirstInAList="index === 0" :dataIndex="index"
            @move-next-in-list="nextInList(index, 'listBarray', deduplicatedSearchResults.length)"
            @move-prev-in-list="prevInList(index, 'listBarray')" @move-out-of-list="exitList" />
    </div>
</template>

<script lang="ts">
import Entry from "./Entry.vue";
import { KeeLog } from "../../common/Logger";
import { getTargetTab } from "../targetTab";
import { EntrySummary } from "../../common/model/EntrySummary";
import { Entry as ModelEntry } from "../../common/model/Entry";
import { SearcherMatchedOnly } from "../../common/SearcherMatchedOnly";
import { configManager } from "../../common/ConfigManager";
import { mapState } from "pinia";
import useStore from "../../store";
import { siteEntriesSectionEntries } from "../siteEntriesSection";
import { flowMatchesFirst } from "../flowMatchOrder";

export default {
    components: { Entry },
    // focusFirstMatch: move the keyboard focus to the first matched entry once there is one (done once).
    props: ["matchedEntriesIn", "frameId", "focusFirstMatch"],
    emits: ["pref-entry-toggle"],
    data() {
        return {
            filteredMatches: null as { entry: EntrySummary; originalIndex: number }[],
            uidMap: new Map<string, number>(),
            aNodes: [],
            bNodes: [],
            searchOnlyMatches: null as SearcherMatchedOnly,
            matchedEntries: this.$props.matchedEntriesIn,
            // URL of the tab the popup was opened on. Empty until looked up.
            tabUrl: "",
            focusedFirstMatch: false
        };
    },
    computed: {
        ...mapState(useStore, [
            "connected",
            "showMatchedLogins",
            "currentSearchTerm",
            "searchResults",
            "KeePassDatabases"
        ]),
        // The "Possible matches for this site" entries shown by KeeSiteEntries.vue. They are
        // listed in this section too, so they are excluded from the other-sites results below.
        // The save view is not visible to this component; when it is, this panel is hidden anyway.
        siteEntries: function (): EntrySummary[] {
            return siteEntriesSectionEntries({
                expiredEntriesMode: configManager.current.expiredEntriesMode,
                connected: this.connected,
                loginsFound: this.showMatchedLogins,
                currentSearchTerm: this.currentSearchTerm,
                saveViewVisible: false,
                tabUrl: this.tabUrl,
                databases: this.KeePassDatabases
            });
        },
        deduplicatedSearchResults: function () {
            if (this.searchResults) {
                const shownUuids = new Set(
                    [...(this.matchedEntries ?? []), ...this.siteEntries].map(e => e.uuid)
                );
                return this.searchResults.filter(e => !shownUuids.has(e.uuid));
            }
            return null;
        }
    },
    watch: {
        matchedEntries: function (newVal) {
            KeeLog.debug("about to reinit");
            this.initAndSearchMatchedEntries(newVal);
        },
        currentSearchTerm: function (newVal) {
            KeeLog.debug("about to reexecute");
            this.searchOnlyMatches.execute(
                newVal,
                this.onSearchOnlyMatchesComplete.bind(this)
            );
        },
        filteredMatches: function (newVal) {
            if (this.focusFirstMatch && !this.focusedFirstMatch && newVal?.length > 0) {
                this.focusedFirstMatch = true;
                this.$nextTick(() => this.focusFirstMatchedEntry());
            }
        }
    },
    beforeUpdate() {
        this.aNodes = [];
        this.bNodes = [];
    },
    created() {
        KeeLog.debug("created. about to init");
        this.initAndSearchMatchedEntries(this.matchedEntries);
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
        setNodesA(node) {
            if (node) this.aNodes.push(node);
        },
        setNodesB(node) {
            if (node) this.bNodes.push(node);
        },
        onSearchOnlyMatchesComplete(entrySummaries: EntrySummary[]) {
            KeeLog.debug("onSearchOnlyMatchesComplete");
            entrySummaries = entrySummaries.sort(function (a, b) {
                if (a.relevanceScore > b.relevanceScore) return -1;
                if (a.relevanceScore < b.relevanceScore) return 1;
                return 0;
            });
            // An entry chosen on an earlier step of the sign-in is listed first, whatever its score.
            entrySummaries = flowMatchesFirst(entrySummaries);
            this.filteredMatches = entrySummaries.map(m => ({
                entry: m,
                originalIndex: this.uidMap.get(m.uuid)
            }));
        },
        nextInList(currentIndex: number, listName: string, listLength: any) {
            const currentVueNode = (listName === "listAarray" ? this.aNodes : this.bNodes).find(
                e => {
            return parseInt(e.dataIndex) === currentIndex;
                }
            );
            if (currentIndex < listLength - 1) {
                // Current treeview implementation seems to have some text node get
                // focus even after we ask the div to get focus. So we have to skip forward 2 and back 1
                currentVueNode.$el.nextElementSibling.nextElementSibling.focus();
            } else if (listName === "listAarray" && this.deduplicatedSearchResults.length > 0) {
                const firstBListVueNode = this.bNodes.find(
                    e => parseInt(e.dataIndex) === 0
                );
                firstBListVueNode.$el.nextElementSibling.focus();
            }
        },
        prevInList(currentIndex: number, listName: string) {
            const currentVueNode = (listName === "listAarray" ? this.aNodes : this.bNodes).find(
                e => parseInt(e.dataIndex) === currentIndex
            );
            if (currentIndex > 0) {
                currentVueNode.$el.previousElementSibling.focus();
            } else if (listName === "listBarray" && this.filteredMatches.length > 0) {
                const lastAListVueNode = this.aNodes.find(
                    e => parseInt(e.dataIndex) === this.filteredMatches.length - 1
                );
                lastAListVueNode.$el.nextElementSibling.focus();
            } else {
                (document.getElementById("searchBox") as HTMLInputElement).focus();
            }
        },
        exitList() {
            (document.getElementById("searchBox") as HTMLInputElement).focus();
        },
        // The first entry card of the matched list. Its direct parent is this component's root.
        focusFirstMatchedEntry() {
            const card = this.$el?.querySelector(":scope > .v-card") as HTMLElement | null;
            card?.focus();
        },
        initAndSearchMatchedEntries(matchedEntries: ModelEntry[]) {
            if (matchedEntries) {
                for (let i = 0; i < matchedEntries.length; i++) {
                    this.uidMap.set(matchedEntries[i].uuid, matchedEntries[i].entryIndex);
                }
            }
            this.searchOnlyMatches = new SearcherMatchedOnly(
                matchedEntries?.map(e => EntrySummary.fromEntry(e)),
                configManager.current.expiredEntriesMode
            );
            KeeLog.debug("about to execute");
            this.searchOnlyMatches.execute(
                this.currentSearchTerm,
                this.onSearchOnlyMatchesComplete.bind(this)
            );
        },
        onPreferredEntryClick(payload: any) {
            this.$emit("pref-entry-toggle", payload);
        }
    }
};
</script>
