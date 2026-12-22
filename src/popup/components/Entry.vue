<template>
    <v-hover>
        <template #default="{ isHovering, props }">
            <v-card
            :data-index="dataIndex"
v-bind="props" ref="card" :tabindex="`${tabindex}`" :elevation="isHovering ? 5 : 2" class="my-2"
                :ripple="false" @focusin="focusin" @focusout="focusout"
                @keyup.context-menu.stop.prevent="showFullDetails" @keyup.arrow-down.stop.prevent="nextInList"
                @keyup.arrow-up.stop.prevent="prevInList" @keyup.arrow-right.stop.prevent="showFullDetails"
                @keyup.arrow-left.stop.prevent="hideFullDetails" @keyup.escape.stop.prevent="exitList"
                @keyup.enter.self.stop.prevent="primaryClickAction" @keyup.enter.ctrl.self.stop.prevent="loadInNewTab">
                <v-container class="ma-0 pa-0 my-2" :style="titleStyle">
                            <v-hover>
                    <v-sheet
class="mr-3 ml-12 my-0"
                        :style="`display: flex; align-items:center; justify-content:space-between; ${isHovering ? 'cursor: pointer' : ''}; column-gap:0.5rem;`" @click.left.exact="primaryClickAction"
                        @click.middle.exact="loadInNewTab" @click.left.ctrl="loadInNewTab"
                        @click.middle.ctrl="primaryClickAction" @click.right.stop.prevent="showFullDetails">
                        <v-sheet class="text-truncate">
                                <v-container fluid class="ma-0 pa-0" style="padding: 0px;">
                                    <v-row no-gutters class="my-0">
                                        <v-col class="text-truncate">
                                            <div class="d-flex align-center ga-1">
                                                <span class="text-truncate" style="min-width: 0">{{ entrySummary.title }}</span>
                                                <span v-if="leakWarning" role="img" :aria-label="leakWarning"
                                                    class="text-error flex-shrink-0 d-inline-flex">
                                                    <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                                        <span>{{ leakWarning }}</span>
                                                    </v-tooltip>
                                                    <mdi-shield-alert />
                                                </span>
                                            </div>
                                        </v-col>
                                        <!-- The chip is its own column: the title column's text is the entry title (the e2e driver matches it). -->
                                        <v-col v-if="isFlowMatch" cols="auto" class="d-flex align-center ga-2 pl-1">
                                            <span class="flex-shrink-0 d-inline-flex">
                                                <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                                    <span>{{ $i18n("signin_flow_continuing_tooltip") }}</span>
                                                </v-tooltip>
                                                <v-chip size="x-small" label variant="flat" color="primary">
                                                    {{ $i18n("signin_flow_continuing") }}
                                                </v-chip>
                                            </span>
                                            <v-btn size="x-small" variant="text" class="text-body-small flex-shrink-0"
                                                @click.stop.prevent="forgetSignInFlow">
                                                {{ $i18n("signin_flow_not_this_account") }}
                                            </v-btn>
                                        </v-col>
                                        <v-col v-if="stepMarker" cols="auto" class="d-flex align-center pl-1">
                                            <span class="flex-shrink-0 d-inline-flex">
                                                <v-chip size="x-small" label variant="tonal">
                                                    {{ $i18n("signin_step_of", [String(stepMarker.step), String(stepMarker.total)]) }}
                                                </v-chip>
                                            </span>
                                        </v-col>
                                        <v-col v-if="hasPasskey" cols="auto" class="d-flex align-center pl-1">
                                            <span class="flex-shrink-0 d-inline-flex kee-passkey-chip">
                                                <v-chip size="x-small" label variant="tonal">
                                                    {{ $i18n("entry_passkey_chip") }}
                                                </v-chip>
                                            </span>
                                        </v-col>
                                        <v-col v-if="expiryInfo" cols="auto" class="d-flex align-center pl-1">
                                            <span class="flex-shrink-0 d-inline-flex kee-expiry-chip">
                                                <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                                    <span>{{ expiryInfo.tooltip }}</span>
                                                </v-tooltip>
                                                <v-chip size="x-small" label variant="flat" :color="expiryInfo.severity">
                                                    {{ expiryInfo.text }}
                                                </v-chip>
                                            </span>
                                        </v-col>
                                    </v-row>
                                    <v-row no-gutters class="my-0">
                                        <v-col
:style="`${expanded ? 'visibility:hidden' : ''}`"
                                            class="text-truncate text-body-small">
                                            {{ usernameDisplayValue }}
                                        </v-col>
                                    </v-row>
                                </v-container>
                        </v-sheet>
                        <v-sheet v-if="isHovering || focussed" class="align-self-center">
                            <v-btn
variant="elevated" color="secondary" size="x-small" icon
                                @click.stop.prevent="toggleFullDetails">
                                <mdi-chevron-down v-if="!expanded" scale="200" />
                                <mdi-chevron-up v-if="expanded" scale="200" />
                            </v-btn>
                        </v-sheet>
                    </v-sheet>
                            </v-hover>
                </v-container>
                <v-card-text class="text-truncate" style="cursor: default; padding: 0px;">
                    <v-slide-y-transition>
                        <v-container v-if="expanded && !!entrySummary.fullDetails" class="my-0 pa-0 mx-2">
                            <v-sheet v-if="leakDetail" class="text-error text-body-small my-2">{{ leakDetail }}</v-sheet>
                            <v-sheet v-if="expiryExact" class="text-body-small my-2">{{ expiryExact }}</v-sheet>
                            <PasskeyPanel v-if="passkey" :passkey="passkey" :entry-uuid="entrySummary.uuid"
                                :db-file-name="entrySummary.dbFileName" :database-name="passkeyDatabaseName"
                                :passkey-only="passkeyOnly" />
                            <Field v-for="f of allFields" :key="f.uuid" :field="f" :show-step="showStep" />
                            <v-sheet class="my-0" style="display: flex; justify-content: space-between;">
                                <v-sheet class="text-truncate">
                                    <v-sheet v-if="databaseLabel" class="text-truncate my-0 kee-entry-database" style="flex-wrap: nowrap; display: flex; align-items: center;">
                                        <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                            <span>{{ databaseLabel }}</span>
                                        </v-tooltip>
                                        <mdi-database class="mr-2" />
                                        <span class="text-truncate text-body-small py-1">{{
                                            databaseLabel
                                        }}</span>
                                    </v-sheet>
                                    <v-sheet class="text-truncate my-0" style="flex-wrap: nowrap; display: flex; align-items: center;">
                                        <v-tooltip
location="top" :disabled="!entryPathIsLong"
                                            :open-delay="tooltipDelay" activator="parent">
                                            <span>{{ fullEntryPath }}</span>
                                        </v-tooltip>
                                        <mdi-folder class="mr-2" />
                                        <span class="text-truncate text-body-small py-1">{{
                                            entryPath
                                        }}</span>
                                    </v-sheet>
                                    <v-sheet class="text-truncate my-0" style="flex-wrap: nowrap; display: flex; align-items: center;">
                                        <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                            <span>{{ entrySummary.url }}</span>
                                        </v-tooltip>
                                        <mdi-cloud class="mr-2" />
                                        <span class="text-truncate text-body-small py-1">{{
                                            entryDomain
                                        }}</span>
                                    </v-sheet>
                                </v-sheet>

                                <v-sheet class="ma-2 shrink d-flex ga-2">
                                    <v-btn v-if="changePasswordUiEnabled && changePasswordSourceUrl" size="small" location="bottom left" icon
                                        :aria-label="$i18n('change_password_button_tooltip')" :disabled="changePasswordBusy"
                                        @click.stop.prevent="changePassword">
                                        <mdi-key-change />
                                        <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                                            <span>{{ $i18n('change_password_button_tooltip') }}</span>
                                        </v-tooltip>
                                    </v-btn>
                                    <v-btn size="small" location="bottom left" icon="mdi-pencil" @click="editEntry">
                                    </v-btn>
                                </v-sheet>
                            </v-sheet>
                            <v-row class="justify-space-between align-center" v-if="isMatchedEntry">
                                <v-col class="text-truncate pt-0 ma-0">
                                    <v-divider class="mt-4 mx-5"></v-divider>
                                    <v-checkbox
:label="$i18n('preferred_matching_entry')"
                                        :model-value="entrySummary.isPreferredMatch"
                                        @update:model-value="onPreferredEntryClick"></v-checkbox>
                                </v-col>
                            </v-row>
                        </v-container>
                    </v-slide-y-transition>
                </v-card-text>
            </v-card>
        </template>
    </v-hover>
</template>

<script lang="ts">
import Field from "./Field.vue";
import PasskeyPanel from "./PasskeyPanel.vue";
import { AddonMessage } from "../../common/AddonMessage";
import { Port } from "../../common/port";
import useStore from "../../store";
import { KeeURL } from "../../common/KeeURL";
import { Action } from "../../common/Action";
import { saveStateForExistingEntry } from "../updateTarget";
import { SaveState } from "../../common/SaveState";
import { Entry, type EntryPasskey } from "../../common/model/Entry";
import { EntrySummary } from "../../common/model/EntrySummary";
import { tooltipDelay } from "../../common/Timings";
import { mapState } from "pinia";
import { CHANGE_PASSWORD_UI_ENABLED, firstHttpUrl, resolveChangePasswordTarget, isHttpUrl } from "../changePasswordFlow";
import { $STR } from "~/common/DollarPolyfills";
import { passwordLeakDetail, passwordLeakWarning } from "../../common/passwordLeak";
import { configManager } from "../../common/ConfigManager";
import { expiryStatus, readReminderDays } from "../../common/expiry";
import { createTabNearTarget, getTargetTab, updateTargetTabUrl } from "../targetTab";
import { expiryChip, expiryExactText, expiryTooltip } from "../../common/expiryDisplay";
import { matchedStepMarker } from "../stepMarker";
import { entryDatabaseLabel } from "../entryDatabase";
import { expandedNeedsDetails } from "../searchRefresh";

export default {
    components: { Field, PasskeyPanel },
    props: ["entrySummary", "isFirstInAList", "entryIndex", "frameId", "dataIndex"],
    emits: ["move-next-in-list", "move-prev-in-list", "move-out-of-list", "pref-entry-toggle"],
    setup() {
        const { updateSaveState } = useStore();
        return { updateSaveState };
    },
    data: () => ({
        expanded: false,
        focussed: false,
        tooltipDelay: tooltipDelay,
        changePasswordBusy: false,
        changePasswordUiEnabled: CHANGE_PASSWORD_UI_ENABLED
    }),
    computed: {
        ...mapState(useStore, ["saveState", "KeePassDatabases"]),
        titleStyle: function () {
            const e = this.entrySummary as EntrySummary;
            return (
                "padding: 0px; background-size:32px; background-position: 8px calc(50% + 0px); background-repeat: no-repeat; background-image:url(data:image/png;base64," +
                e.icon.iconImageData +
                ")"
            );
        },
        usernameDisplayValue: function () {
            const e = this.entrySummary as EntrySummary;
            return e && e.usernameValue
                ? e.usernameValue
                : "[" + $STR("noUsername_partial_tip") + "]";
        },
        tabindex: function () {
            return "0"; //this.isFirstInAList ? "0" : "-1"; // new treeview component needs this to be 0 for everything
        },
        allFields: function () {
            const e = this.entrySummary.fullDetails as Entry;
            return e.fields;
        },
        entryDomain: function () {
            const urlStr = this.entrySummary.url;
            if (!urlStr || urlStr.length < 4) return "<unknown>";
            const kurl = KeeURL.fromString(urlStr);
            if (!kurl) {
                return "<error>";
            }
            return kurl.domainWithPort || kurl.url.host;
        },
        entryPath: function () {
            // "... > " stands for the database name, so it is not used when the database has its own line.
            if (!this.entryPathIsLong || this.databaseLabel) {
                return this.fullEntryPath;
            }
            const e = this.entrySummary.fullDetails as Entry;
            return "... > " + e.parentGroup.path;
        },
        entryPathIsLong: function () {
            return this.fullEntryPath.length > 35;
        },
        fullEntryPath: function () {
            const e = this.entrySummary.fullDetails as Entry;
            // The database has its own line when several are open.
            if (this.databaseLabel) return e.parentGroup.path;
            return e.database.name + " > " + e.parentGroup.path;
        },
        // The entry's database, shown in the expanded view only when several databases are open.
        databaseLabel: function () {
            return entryDatabaseLabel(this.entrySummary.fullDetails as Entry, this.KeePassDatabases);
        },
        // Data-breach warning for the title row and the expanded details. Both are "" when there is none.
        leakWarning: function () {
            const e = this.entrySummary as EntrySummary;
            return passwordLeakWarning(e.passwordLeaked, e.passwordLeakCount);
        },
        leakDetail: function () {
            const e = this.entrySummary as EntrySummary;
            return passwordLeakDetail(e.passwordLeaked, e.passwordLeakCount);
        },
        // "Expired" or "Expires in N days" (see expiryChip), with its tooltip. Null when there is nothing
        // to report.
        expiryInfo: function () {
            const e = this.entrySummary as EntrySummary;
            if (!e.expiryTime) return null;
            const status = expiryStatus(e.expiryTime, Date.now(), readReminderDays(configManager.current.expiryReminderDays));
            const chip = expiryChip(status);
            return chip ? { ...chip, tooltip: expiryTooltip(e.expiryTime) } : null;
        },
        // The exact expiry for the expanded view, or "" when the entry does not expire.
        expiryExact: function () {
            const e = this.entrySummary as EntrySummary;
            return e.expiryTime ? expiryExactText(e.expiryTime) : "";
        },
        // The entry's first http(s) URL, or null when there is none (the button is then hidden).
        changePasswordSourceUrl: function () {
            const e = this.entrySummary.fullDetails as Entry;
            return firstHttpUrl(e?.URLs);
        },
        isMatchedEntry: function () {
            const e = this.entrySummary as EntrySummary;
            return typeof e.isPreferredMatch === "boolean";
        },
        // Chosen by an earlier step of the current sign-in (set by the page on matched entries).
        isFlowMatch: function () {
            const e = this.entrySummary as EntrySummary;
            return e.isFlowMatch === true;
        },
        // The passkey shown in the Passkey panel. The full entry has the current one once it is loaded, so a
        // removal is reflected there; the summary's copy is used until then.
        passkey: function (): EntryPasskey | undefined {
            const e = this.entrySummary as EntrySummary;
            return e.fullDetails ? (e.fullDetails as Entry).passkey : e.passkey;
        },
        passkeyOnly: function (): boolean {
            const e = this.entrySummary as EntrySummary;
            return Entry.isPasskeyOnly(e.fullDetails ?? e);
        },
        passkeyDatabaseName: function (): string {
            const e = this.entrySummary as EntrySummary;
            return e.fullDetails?.database?.name ?? e.dbFileName;
        },
        // An entry with a passkey, alone or next to a password. Shown with a chip; filling is decided
        // elsewhere (an entry with only a passkey is never filled).
        hasPasskey: function () {
            return Entry.hasPasskey(this.entrySummary as EntrySummary);
        },
        // "Step n of m" for an entry matched as one step of a multi-step sign-in, else null.
        stepMarker: function () {
            return matchedStepMarker(this.entrySummary as EntrySummary);
        },
        // Field step chips are shown only for multi-step entries, and only once the full details are loaded.
        showStep: function () {
            const e = this.entrySummary.fullDetails as Entry;
            return !!e && Entry.isMultiStep(e);
        }
    },
    watch: {
        // A search refresh replaces the summary of an entry that is still expanded. The new summary
        // has no details yet, so they are asked for again and the card stays open.
        entrySummary: function (newVal: EntrySummary) {
            if (expandedNeedsDetails(this.expanded, newVal?.fullDetails)) this.requestFullDetails();
        }
    },
    methods: {
        // Drops the sign-in flow so the page re-ranks its entries. The list is stale afterwards, so the
        // popup closes, as the preferred-entry toggle does.
        forgetSignInFlow(event?: Event) {
            event?.stopPropagation();
            Port.postMessage({ action: Action.ForgetSignInFlow } as AddonMessage);
            window.close();
        },
        toggleFullDetails() {
            if (!this.expanded) {
                this.showFullDetails();
            } else {
                this.hideFullDetails();
            }
        },
        showFullDetails() {
            if (!this.expanded && !this.entrySummary.fullDetails) {
                this.requestFullDetails();
            }
            this.expanded = true;
        },
        requestFullDetails() {
            Port.postMessage({
                findMatches: {
                    uuid: this.entrySummary.uuid,
                    DBfilename: this.entrySummary.dbFileName
                }
            } as AddonMessage);
        },
        hideFullDetails() {
            this.expanded = false;
        },
        async editEntry() {
            const entry = this.entrySummary.fullDetails as Entry;
            const updatedSaveState = await saveStateForExistingEntry(this.saveState as SaveState, entry);
            this.updateSaveState(updatedSaveState);
        },
        focusin: function (e) {
            if (!(this.$refs.card as any).$el.contains(e.relatedTarget)) {
                this.focussed = true;
            }
        },
        focusout: function (e) {
            if (!(this.$refs.card as any).$el.contains(e.relatedTarget)) {
                this.focussed = false;
            }
        },
        async primaryClickAction() {
            if (this.entryIndex !== undefined) {
                // We are expected to fill an already discovered entry
                this.manualFill();
            } else {
                // Overwriting the Kee Vault tab causes much confusion so prevent that from happening
                // The target tab is the page the popup is for, which is not the active tab of the
                // current window when the popup is floating
                const targetTab = await getTargetTab();
                // Same as the match patterns https://<host>/* , which ignore the port
                const vaultHosts = ["keevault.pm", "app-beta.kee.pm", "app-dev.kee.pm"];
                let targetUrl: URL | null = null;
                try {
                    targetUrl = new URL(targetTab?.url);
                } catch {
                    // No usable URL, so it is not Kee Vault
                }
                if (targetUrl?.protocol === "https:" && vaultHosts.includes(targetUrl.hostname)) {
                    await this.loadInNewTab();
                } else {
                    await this.loadInSameTab();
                }
            }
        },
        async loadInSameTab() {
            await updateTargetTabUrl(this.entrySummary.url);
            window.close();
        },
        async loadInNewTab() {
            await createTabNearTarget({ url: this.entrySummary.url });
            window.close();
        },
        manualFill() {
            Port.postMessage({
                action: Action.ManualFill,
                selectedEntryIndex: this.entryIndex,
                frameId: this.frameId
            });
            window.close();
        },
        nextInList() {
            this.$emit("move-next-in-list");
        },
        prevInList() {
            this.$emit("move-prev-in-list");
        },
        exitList() {
            this.$emit("move-out-of-list");
        },
        // Opens the site's change-password page, or the entry's own URL when none is found.
        async changePassword() {
            const url = this.changePasswordSourceUrl;
            if (!url || this.changePasswordBusy) return;
            this.changePasswordBusy = true;
            try {
                const target = await resolveChangePasswordTarget(url, {
                    send: msg => Port.postMessage(msg)
                });
                if (isHttpUrl(target)) {
                    await createTabNearTarget({ url: target });
                    window.close();
                }
            } finally {
                this.changePasswordBusy = false;
            }
        },
        onPreferredEntryClick() {
            // json may be unncessary
            this.$emit("pref-entry-toggle", { uuid: JSON.parse(JSON.stringify(this.entrySummary.uuid)) });
        }
    }
};
</script>
