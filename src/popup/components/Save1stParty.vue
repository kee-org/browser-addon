<template>
    <div>
        <v-alert
v-if="showUpdateOffer" border="top" border-color="primary" type="info" :icon="false" elevation="2"
            class="mb-3" role="alert">
            <p class="font-weight-medium">{{ $i18n("update_existing_offer_title", updateTarget.label) }}</p>
            <div class="d-flex ga-2 mt-2 flex-wrap">
                <v-btn color="primary" size="small" :loading="updatingTarget" :disabled="updatingTarget"
                    @click="reviewAndUpdate">
                    {{ $i18n("update_existing_offer_review") }}
                </v-btn>
                <v-btn size="small" variant="text" :disabled="updatingTarget" @click="saveAsNew">
                    {{ $i18n("update_existing_offer_save_as_new") }}
                </v-btn>
            </div>
            <p v-if="updateTargetUnavailable" class="mt-2">{{ $i18n("update_existing_offer_unavailable") }}</p>
        </v-alert>
        <v-alert
v-if="crossSiteParts" border="top" border-color="warning" type="warning" :icon="false" elevation="2"
            class="mb-3" role="alert">
            <p class="font-weight-medium">
                {{ crossSiteParts.before }}<strong>{{ crossSiteParts.host }}</strong>{{ crossSiteParts.after }}
            </p>
        </v-alert>
        <v-slide-y-transition>
            <v-container class="my-3 pa-0" style="padding: 0px;">
                <!-- Autofocus only for a new entry. Vuetify focuses it ~50 ms after the field shows, which would take the focus from a field the user has just clicked when editing an existing entry. -->
                <v-row>
                    <v-col>
                        <v-text-field
:label="$i18n('title')" :model-value="saveState.newEntry.title" variant="filled"
                            density="comfortable" hide-details="auto" type="text" :autofocus="!editingExisting"
                            @update:model-value="setTitle" @focus="onTitleFocus" @blur="onTitleBlur">
                            <template v-if="titleFocussed && resettableTitle" #append>
                                    <v-btn size="x-small" icon class="ml-1" @click="resetTitle">
                                        <mdi-undo scale="175" />
                                    </v-btn>
                            </template>
                        </v-text-field>
                    </v-col>
                </v-row>

                <v-row v-if="showExpirySelect">
                    <v-col>
                        <v-select
:label="$i18n('expiry_label')" :model-value="expiryChoice" :items="expiryItems" item-title="title"
                            item-value="value" variant="filled" density="comfortable" hide-details="auto"
                            :hint="expiryHint" persistent-hint @update:model-value="setExpiryChoice" />
                    </v-col>
                </v-row>

                <FieldEditor
v-for="f of saveState.newEntry.fields" :key="f.uuid" :field="f" :show-step="showStepChips"
                    :removable="isRemovable(f)" @field-value-changed="fieldValueChanged" @field-marked="fieldMarked" />
                <p v-if="carriedUsernameSite" class="text-body-small mt-1 mb-0">
                    {{ $i18n("signin_username_carried", [carriedUsernameSite]) }}
                </p>
            </v-container>
        </v-slide-y-transition>
        <v-alert
v-if="showURLMismatchWarning" border="top" border-color="primary" type="warning" :icon="false"
            elevation="1" class="my-3">
            <v-row density="compact">
                <v-col>
                    <p>{{ $i18n("url_mismatch_1") }}</p>
                    <p>{{ $i18n("url_mismatch_2") }}</p>
                    <p>{{ $i18n("url_mismatch_3") }}</p>
                </v-col>
            </v-row>
            <v-row density="compact">
                <v-col class="my-0 py-0">
                    <div>
                        <v-checkbox
v-model="differentSiteConfirmation" class="my-0 py-0" hide-details
                            :label="$i18n('url_mismatch_confirm', entryDomain)" />
                    </div>
                </v-col>
            </v-row>
        </v-alert>
        <v-container style="display: flex; width: 100%; justify-content: space-between;">
            <v-btn color="tertiary" @click="cancel">
                {{ $i18n("cancel") }}
            </v-btn>
            <v-btn
v-if="!loading && !editingExisting && !skipWhere" color="primary"
                @click="nextClicked">
                {{ $i18n("next") }}
            </v-btn>
            <v-btn v-if="!loading && !editingExisting && skipWhere" color="primary" @click="saveEntry">
                {{ $i18n("save") }}
            </v-btn>
            <v-btn v-if="loading" loading disabledcolor="primary"> ......... </v-btn>
            <v-btn
v-if="editingExisting" :disabled="showURLMismatchWarning && !differentSiteConfirmation"
                color="primary" @click="updateEntry">
                {{ $i18n("update") }}
            </v-btn>
        </v-container>
        <v-alert
v-if="editingExisting" border="top" border-color="primary" type="info" :icon="false" elevation="1"
            class="my-4">
            <v-row class="align-center">
                <v-col class="grow">
                    {{ $i18n("make_additional_changes_using_full_editor") }}
                </v-col>
            </v-row>
            <v-row class="align-center">
                <v-col class="grow">
                    <v-btn size="small" @click="openFullEntryEditor">
                        {{ $i18n("open_full_editor") }}
                    </v-btn>
                </v-col>
            </v-row>
        </v-alert>
    </div>
</template>

<script lang="ts">
import { Port } from "../../common/port";
import { Action } from "../../common/Action";
import { SaveState } from "../../common/SaveState";
import { Entry } from "../../common/model/Entry";
import FieldEditor from "./FieldEditor.vue";
import { Field } from "../../common/model/Field";
import { AddonMessage } from "../../common/AddonMessage";
import { KeeURL } from "../../common/KeeURL";
import { TemporaryIDString, GroupSummary } from "../../common/model/GroupSummary";
import { configManager } from "../../common/ConfigManager";
import { DatabaseSummary } from "../../common/model/DatabaseSummary";
import { Database } from "../../common/model/Database";
import { Group } from "../../common/model/Group";
import { SearcherAll } from "../../common/SearcherAll";
import useStore from "../../store";
import { mapState } from "pinia";
import { KeeLog } from "~/common/Logger";
import { getTargetTab } from "~/popup/targetTab";
import { sameSite, siteLabel } from "../../common/sameSite";
import type { UpdateTarget } from "../../common/SubmittedData";
import { fetchEntryDetails, saveStateForExistingEntry, updateOfferVisible } from "../updateTarget";
import { FeatureFlags } from "../../common/FeatureFlags";
import {
    EXPIRY_PRESETS,
    type ExpiryChoice,
    choiceForExpiryChange,
    expiryChangeForChoice
} from "../../common/expiry";
import { localExpiryDate } from "../../common/expiryDisplay";
import { hasMarkedFields, isRemovableField, markFieldForRemoval, removeMarkedFields } from "../fieldRemoval";

export default {
    components: {
        FieldEditor
    },
    emits: ["cancel-clicked", "save-where-clicked", "save-as-new-clicked"],
    setup() {
        const { updateSaveState } = useStore();
        return { updateSaveState };
    },
    data: () => ({
        originalFields: [],
        differentSiteConfirmation: false,
        loading: true,
        preferToSkipWhere: false,
        skipWhere: false,
        domainMatchesExistingEntry: false,
        preferredGroupUuid: null,
        preferredDb: null,
        primaryFound: false,
        titleFocussed: true,
        // undefined until the active tab has been looked up, so no banner flashes on open
        currentTabUrl: undefined as string | null | undefined,
        // C8: the update offer while the existing entry is being fetched, and after a failed fetch
        updatingTarget: false,
        updateTargetUnavailable: false
    }),
    computed: {
        ...mapState(useStore, ["saveState", "KeePassDatabases", "ActiveKeePassDatabaseIndex"]),
        resettableTitle: function () {
            return (
                this.saveState.titleResetValue !==
                this.saveState.newEntry.title
            );
        },
        editingExisting: function () {
            const e = (this.saveState as SaveState).newEntry;
            return e.database.fileName && e.database.root.uuid !== TemporaryIDString;
        },
        // Whether the field list shows read-only step chips (the entry has more than one sign-in step).
        showStepChips: function (): boolean {
            return Entry.isMultiStep(this.saveState.newEntry as Entry);
        },
        showURLMismatchWarning: function () {
            return this.saveState.showURLMismatchWarning;
        },
        updateTarget: function (): UpdateTarget | undefined {
            return this.saveState.submittedData?.updateTarget;
        },
        // Site where the username was typed on an earlier step of this sign-in, or null when it was not carried.
        carriedUsernameSite: function (): string | null {
            return this.saveState.submittedData?.usernameCarriedFrom?.site || null;
        },
        showUpdateOffer: function () {
            return updateOfferVisible(this.saveState, !!this.editingExisting);
        },
        // Host the offered credentials were submitted on, when that is a different site from the
        // tab the popup is open on. Null when there is nothing to warn about.
        crossSiteHost: function () {
            if (this.currentTabUrl === undefined) return null;
            const submittedUrl = this.saveState.submittedData?.url;
            if (!submittedUrl || sameSite(submittedUrl, this.currentTabUrl)) return null;
            return siteLabel(submittedUrl);
        },
        crossSiteParts: function () {
            if (!this.crossSiteHost) return null;
            // Split the translated sentence around a marker so only the host is emphasised.
            const marker = "\u0001";
            const [before, after = ""] = this.$i18n("credentials_from_other_site", marker).split(marker);
            return { before, after, host: this.crossSiteHost };
        },
        entryDomain: function () {
            const urlStr = (this.saveState as SaveState).newEntry.URLs[0];
            if (!urlStr || urlStr.length < 4) return "<unknown>";
            const kurl = KeeURL.fromString(urlStr);
            if (!kurl) {
                return "<error>";
            }
            return kurl.domainWithPort || kurl.url.host;
        },
        // The database the entry will be written to: the one it is in, or the one a new entry is
        // expected to go to (the remembered group, else the active database).
        expiryTargetDb: function () {
            const fileName = this.editingExisting
                ? (this.saveState as SaveState).newEntry.database.fileName
                : (this.preferredDb?.fileName ?? this.KeePassDatabases?.[this.ActiveKeePassDatabaseIndex]?.fileName);
            return (this.KeePassDatabases as Database[]).find(db => db.fileName === fileName);
        },
        // The expiry select is shown only when that database's session can write expiry.
        showExpirySelect: function () {
            const db = this.expiryTargetDb;
            return !!db && FeatureFlags.serverSupportsEntryExpiryWrite(db.sessionFeatures ?? []);
        },
        // The change the user chose. A new entry defaults to "never", and an existing one to "keep".
        expiryChoice: function (): ExpiryChoice {
            const change = (this.saveState as SaveState).newEntry.expiryChange;
            if (!change && !this.editingExisting) return "never";
            return choiceForExpiryChange(change);
        },
        expiryItems: function () {
            const items: { title: string; value: ExpiryChoice }[] = [];
            if (this.editingExisting) items.push({ title: this.$i18n("expiry_keep"), value: "keep" });
            items.push({ title: this.$i18n("expiry_never"), value: "never" });
            for (const preset of EXPIRY_PRESETS) {
                items.push({ title: this.$i18n("expiry_preset_" + preset), value: preset });
            }
            return items;
        },
        // Under a preset, the date it gives. Under "keep", the date the entry expires now, if it does.
        expiryHint: function () {
            const entry = (this.saveState as SaveState).newEntry;
            const change = entry.expiryChange;
            if (change?.kind === "iso") {
                return this.$i18n("expiry_hint", localExpiryDate(change.iso));
            }
            if (this.expiryChoice === "keep" && entry.expiryTime) {
                return this.$i18n("expiry_current", localExpiryDate(entry.expiryTime));
            }
            return "";
        },
        displayWhereReason: function () {
            if (this.loading || !this.preferToSkipWhere) return null;
            return this.domainMatchesExistingEntry
                ? this.$i18n("skip_where_reason_domain_entry_exists")
                : this.primaryFound
                    ? this.$i18n("skip_where_reason_group_not_found")
                    : null;
        }
    },
    async mounted() {
        try {
            const tab = await getTargetTab();
            this.currentTabUrl = tab?.url ?? null;
        } catch (e) {
            KeeLog.warn("Could not read the current tab URL: " + e);
            this.currentTabUrl = null;
        }
        this.preferToSkipWhere = configManager.current.rememberMRUGroup;
        const dbs = this.KeePassDatabases as Database[];
        const { preferredGroupUuid, preferredDb, primaryFound } = this.getPreferredGroup(
            configManager.current.mruGroup,
            dbs
        );
        this.preferredGroupUuid = preferredGroupUuid;
        if (this.preferToSkipWhere) {
            this.preferredDb = preferredDb;
            this.primaryFound = primaryFound;

            this.domainMatchesExistingEntry = this.anyEntryMatchesNewDomain();

            if (this.preferredGroupUuid && this.preferredDb && !this.domainMatchesExistingEntry) {
                this.skipWhere = true;
            }
        }
        this.loading = false;
    },
    methods: {
        cancel: function () {
            this.$emit("cancel-clicked");
        },
        // Opens the entry that the submitted password would update, in the edit view with the new
        // password filled in (the same state as the entry's edit button).
        reviewAndUpdate: async function () {
            const target = this.updateTarget as UpdateTarget;
            if (!target) return;
            this.updatingTarget = true;
            this.updateTargetUnavailable = false;
            const entry = await fetchEntryDetails(target, msg => Port.postMessage(msg));
            this.updatingTarget = false;
            if (!entry) {
                this.updateTargetUnavailable = true;
                return;
            }
            const ss = JSON.parse(JSON.stringify(this.saveState));
            this.updateSaveState(await saveStateForExistingEntry(ss, entry));
        },
        // Leaves the offer and continues with the normal new-entry flow (handled by App.vue).
        saveAsNew: function () {
            this.$emit("save-as-new-clicked");
        },
        nextClicked: function () {
            this.$emit("save-where-clicked", this.displayWhereReason, this.preferredGroupUuid);
        },
        saveEntry: function () {
            this.applyMarkedRemovals();
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                parentGroup: new GroupSummary({ uuid: this.preferredGroupUuid }),
                database: this.preferredDb
            });
            this.updateSaveState(updatedSaveState);
            Port.postMessage({ action: Action.CreateEntry } as AddonMessage);
            window.close();
        },
        updateEntry: function () {
            this.applyMarkedRemovals();
            Port.postMessage({ action: Action.UpdateEntry } as AddonMessage);
            window.close();
        },
        openFullEntryEditor() {
            const entry = (JSON.parse(JSON.stringify(this.saveState)) as SaveState).newEntry;
            Port.postMessage({
                loginEditor: {
                    uuid: entry.uuid,
                    DBfilename: entry.database.fileName
                }
            } as AddonMessage);
            window.close();
        },
        // Records the expiry choice on the entry; the background writes it on save (see jsonrpcClient).
        setExpiryChoice: function (choice: ExpiryChoice) {
            if (!choice) return;
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                expiryChange: expiryChangeForChoice(choice, Date.now())
            });
            this.updateSaveState(updatedSaveState);
        },
        setTitle: function (value) {
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                title: value
            });
            this.updateSaveState(updatedSaveState);
        },
        resetTitle: function () {
            this.setTitle(JSON.parse(JSON.stringify(this.saveState.titleResetValue)));
        },
        fieldValueChanged: function (change) {
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            const originalFieldIndex = (JSON.parse(JSON.stringify(this.saveState)) as SaveState).newEntry.fields.findIndex(f => f.uuid === change.uuid);
            const originalField = (JSON.parse(JSON.stringify(this.saveState)) as SaveState).newEntry.fields[
                originalFieldIndex
            ];
            const newField = new Field({
                ...originalField,
                value: change.value
            });
            //TODO:5: faster deep clone
            const newFields = JSON.parse(
                JSON.stringify(updatedSaveState.newEntry.fields)
            ) as Field[];
            newFields[originalFieldIndex] = newField;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                fields: newFields
            });
            this.updateSaveState(updatedSaveState);
        },
        // Whether the field has a remove control. The username and password never do (J(b)).
        isRemovable: function (field: Field) {
            return isRemovableField(this.saveState.newEntry.fields, field);
        },
        // Marks or unmarks a field for removal. Nothing is removed until the user saves.
        fieldMarked: function ({ uuid, marked }: { uuid: string; marked: boolean }) {
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                fields: markFieldForRemoval(updatedSaveState.newEntry.fields, uuid, marked)
            });
            this.updateSaveState(updatedSaveState);
        },
        // Drops the marked fields. Called only when the user saves, before the save is sent.
        applyMarkedRemovals: function () {
            if (!hasMarkedFields(this.saveState.newEntry.fields)) return;
            const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState))) as SaveState;
            updatedSaveState.newEntry = new Entry({
                ...updatedSaveState.newEntry,
                fields: removeMarkedFields(updatedSaveState.newEntry.fields)
            });
            this.updateSaveState(updatedSaveState);
        },
        getPreferredGroup: function (mruGroup: { [key: string]: string }, dbs: Database[]) {
            if (!mruGroup) {
                return { preferredGroupUuid: null, preferredDb: null, primaryFound: false };
            }

            let primaryFound = false;
            const UUIDs = [];
            const primaryUuid = mruGroup["{<{{<<kee-primary>>}}>}"];
            if (primaryUuid) {
                primaryFound = true;
                UUIDs.push(primaryUuid);
            }

            // We normally expect the value in the primary key to be correct but it may not
            // be if the user has just upgraded from Kee 3.4 or lower, or if they have a
            // particuarlly complex set of databases with different filenames and/or duplicate
            // UUIDs or if they constantly switch back and forth between multiple databases so
            // we may as well try the one specific to the currently open database, although
            // only if there is a single open database.
            if (dbs.length === 1 && mruGroup[dbs[0].fileName]) {
                if (mruGroup[dbs[0].fileName] !== UUIDs[0]) {
                    UUIDs.push(mruGroup[dbs[0].fileName]);
                }
            }

            for (const groupId of UUIDs) {
                if (!groupId) continue;
                const matchedDb = dbs.find(db => Group.containsId(db.root, groupId));
                if (matchedDb) {
                    return {
                        preferredGroupUuid: groupId,
                        preferredDb: new DatabaseSummary({
                            fileName: matchedDb.fileName,
                            root: new GroupSummary({ uuid: TemporaryIDString })
                        }),
                        primaryFound
                    };
                }
            }
            return {
                preferredGroupUuid: null,
                preferredDb: null,
                primaryFound
            };
        },
        anyEntryMatchesNewDomain: function () {
            const urlStr = JSON.parse(JSON.stringify((this.saveState as SaveState).newEntry.URLs[0]));
            if (!urlStr || urlStr.length < 4) return false;
            const kurl = KeeURL.fromString(urlStr);
            if (!kurl) {
                return false;
            }
            const search = new SearcherAll(
                {
                    KeePassDatabases: this.KeePassDatabases,
                    ActiveKeePassDatabaseIndex: this.ActiveKeePassDatabaseIndex
                } as any,
                {
                    version: 1,
                    searchAllDatabases: configManager.current.searchAllOpenDBs,
                    maximumResults: 1
                }
            );
            const results = search.execute("", undefined, [kurl.domainOrIPAddress]);
            return !!results?.length;
        },
        onTitleFocus() {
            this.titleFocussed = true;
        },
        onTitleBlur() {
            this.titleFocussed = false;
        }
    }
};
</script>
