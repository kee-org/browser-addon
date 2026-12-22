<template>
    <v-app class="">
        <v-app-bar v-model="showSearchPanel" class="py-1" density="compact" style="max-width: 400px">
            <SearchInput />
        </v-app-bar>
        <v-main>
            <v-container ref="scrollContainer" fluid class="overflow-auto app_height" style="padding: 8px 12px">
                <div>
                    <v-alert v-show="showSaveRecovery" color="secondary" border="top" border-color="primary"
                        elevation="1" class="mt-2">
                        <v-row density="compact">
                            <v-col>{{ $i18n("unsaved_changes") }}</v-col>
                        </v-row>
                        <v-row density="compact" class="py-1 align-start">
                            <v-col>
                                <v-btn color="primary" size="small" @click="saveRecover">
                                    {{ $i18n("continue_saving") }}
                                </v-btn>
                            </v-col>
                            <v-col>
                                <v-btn color="tertiary" size="small" @click="saveDiscard">
                                    {{ $i18n("discard_changes") }}
                                </v-btn>
                            </v-col>
                        </v-row>
                    </v-alert>
                    <v-alert v-show="showSaveResult" color="secondary" border="top" border-color="primary"
                        elevation="1" class="mt-2">
                        <v-row density="compact">
                            <v-col>{{ $i18n("you_recently_saved") }}</v-col>
                        </v-row>
                        <v-row density="compact" class="py-1 align-start">
                            <v-col>
                                <v-btn size="small" @click="openFullEntryEditor">
                                    {{ $i18n("open_full_editor") }}
                                </v-btn>
                            </v-col>
                            <v-spacer />
                        </v-row>
                    </v-alert>

                    <div v-if="showNotifications" id="notifications" class="pt-4 mt-2">
                        <Notification v-for="n of notifications" :key="n.id" :notification="n" />
                    </div>
                    <KeeExpiryNotice :matched-entries="cachedMatchedEntries" :save-view-visible="showSaveStart || showSaveWhere" />
                    <KeeSiteEntries :save-view-visible="showSaveStart || showSaveWhere" />
                    <SearchResults v-show="showSearchPanel" :matched-entries-in="cachedMatchedEntries" :frame-id="frameId"
                        :focus-first-match="matchesLaunch && !generatorOpenedByLaunch"
                        @pref-entry-toggle="prefEntryToggle" />
                    <Save1stParty v-if="showSaveStart && !showSaveWhere" @save-where-clicked="saveWhere"
                        @cancel-clicked="saveDiscard" @save-as-new-clicked="saveAsNew" />
                    <SaveWhere v-if="showSaveWhere" :display-reason="displayWhereReason"
                        :preferred-group-uuid="preferredGroupUuid" />
                </div>
            </v-container>
        </v-main>


        <v-btn v-show="showSearchPanel && !showSaveRecovery" position="fixed" location="bottom right" color="primary"
            style="bottom: 70px; right: 16px" :class="hasSubmittedData ? 'pulse-button' : ''" icon @click="saveStart">
            <mdi-plus scale="150" />
            <v-tooltip location="left" :open-delay="tooltipDelay" activator="parent">
                <span>{{ $i18n("create_new_entry") }}</span>
            </v-tooltip>
        </v-btn>

        <v-footer app height="auto" style="padding:8px;">
            <!-- <v-container style="padding:8px;"></v-container> -->
            <v-btn id="password-open-kee-vault" :aria-label="$i18n('Menu_Button_open_kee_vault_label')"
                class="ml-0 mr-1" size="small" icon @click="openKeeVault">
                <v-img width="24px" height="24px" src="/assets/images/48-kee-vault.png" />
                <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                    <span>{{ $i18n("Menu_Button_open_kee_vault_label") }}</span>
                </v-tooltip>
            </v-btn>

            <v-btn v-show="showOpenKeePassButton" id="password-open-keepass"
                :aria-label="$i18n('Menu_Button_open_keepass_label')" class="mr-1 ml-n1" size="small" icon
                @click="openKeePass">
                <v-img width="24px" height="24px" src="/assets/images/48-keepass.png" />
                <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                    <span>{{ $i18n("Menu_Button_open_keepass_label") }}</span></v-tooltip>
            </v-btn>
            <v-divider vertical />
            <mdi-lock :color="statusIconColour" class="mx-1" />

            <div class="text-body-small py-1 shrink"
                style="word-break: break-word; overflow-wrap: break-word; max-width: 210px; font-size: 0.8rem">
                {{ connectionStatus }}
                <v-tooltip location="top" :open-delay="tooltipDelay" activator="parent">
                    <span>{{ connectionStatusDetail }}</span>
                </v-tooltip>
            </div>
            <!--
            <v-spacer /> -->

            <v-btn icon size="small" class="ms-auto">
                <mdi-menu scale="150" />
                <v-menu location="top" activator="parent">
                    <v-list>
                        <v-list-item @click="showHelp">
                            <v-list-item-title class="text-right text-body-medium">
                                {{ $i18n("Help_Centre_Button_label") }}
                            </v-list-item-title>
                            <template #append>
                                <mdi-help class="ml-2" />
                            </template>
                        </v-list-item>
                        <v-list-item @click="showOptions">
                            <v-list-item-title class="text-right text-body-medium">
                                {{ $i18n("Menu_Button_options_label") }}
                            </v-list-item-title>
                            <template #append>
                                <mdi-cog class="ml-2" />
                            </template>
                        </v-list-item>
                        <v-list-item v-show="showSearchPanel" @click="showPasswordGenerator = true">
                            <v-list-item-title class="text-right text-body-medium">
                                {{ $i18n("Menu_Button_copyNewPasswordToClipboard_label") }}
                            </v-list-item-title>
                            <template #append>
                                <mdi-flash class="ml-2" />
                            </template>
                        </v-list-item>
                    </v-list>
                </v-menu>
            </v-btn>
        </v-footer>
        <PasswordGenerator v-if="showPasswordGenerator" ref="generator" :standalone="true"
            :topmost="generatorOpenedByLaunch" :can-insert="generatorLaunch?.canInsert === true"
            :password-rules="generatorLaunch?.passwordRules" @dialog-closed="passwordGeneratorClosed"
            @copy-to-clipboard="copyToClipboard" />
        <v-snackbar :model-value="!!removalNotice" :color="removalNotice?.ok ? 'success' : 'error'" timeout="8000"
            location="top" @update:model-value="v => { if (!v) removalNotice = null; }">
            {{ removalNotice ? $i18n(removalNotice.key) : "" }}
        </v-snackbar>
        <v-snackbar :model-value="!!upgradeNotice" color="success" :timeout="-1" closable multi-line location="bottom"
            @update:model-value="v => { if (!v) upgradeNotice = null; }">
            {{ upgradeNotice ? $i18n("passkey_upgrade_notice", [upgradeNotice.rpId, upgradeNotice.title]) : "" }}
            <template #actions>
                <v-btn variant="text" @click.stop.prevent="undoUpgradeNotice">{{ $i18n("passkey_upgrade_undo") }}</v-btn>
                <v-btn variant="text" @click.stop.prevent="openUpgradeInApp">{{ $i18n("passkey_open_in_app") }}</v-btn>
            </template>
        </v-snackbar>
    </v-app>
</template>

<script lang="ts">
import Notification from "./components/Notification.vue";
import SearchInput from "./components/SearchInput.vue";
import SearchResults from "./components/SearchResults.vue";
import KeeSiteEntries from "./components/KeeSiteEntries.vue";
import KeeExpiryNotice from "./components/KeeExpiryNotice.vue";
import Save1stParty from "./components/Save1stParty.vue";
import SaveWhere from "./components/SaveWhere.vue";
import PasswordGenerator from "../common/components/PasswordGenerator.vue";
import { Port } from "../common/port";
import { Action } from "../common/Action";
import { removalNotice } from "./removePasskeyFlow";
import { requestUpgradeNotice, undoUpgradeNotice as runUndoUpgradeNotice, upgradeNotice } from "./upgradeNoticeFlow";
import { KeeLog } from "../common/Logger";
import { createTabNearTarget, getTargetTab } from "./targetTab";
import { SaveState } from "../common/SaveState";
import { Entry } from "../common/model/Entry";
import { supplementEntryState } from "./supplementEntryState";
import { fetchFavicon, getFaviconUrl } from "./favicon";
import { autoRecoveryTimeMs, manualRecoveryPromptTimeMs, tooltipDelay } from "../common/Timings";
import { SaveEntryResult } from "../common/SaveEntryResult";
import { DEFAULT_PASSWORD_FIELD_NAME, DEFAULT_USERNAME_FIELD_NAME, Field } from "../common/model/Field";
import { Locator } from "../common/model/Locator";
import { copyStringToClipboard } from "../common/copyStringToClipboard";
import { configManager } from "../common/ConfigManager";
import { AddonMessage } from "../common/AddonMessage";
import useStore from "../store";
import { mapState } from "pinia";
import punycode from "punycode/";
import { withoutUpdateTarget } from "./updateTarget";

let insertResultListener: ((m: AddonMessage) => void) | undefined;

export default {
    components: {
        Notification: Notification,
        SearchResults: SearchResults,
        KeeSiteEntries: KeeSiteEntries,
        KeeExpiryNotice: KeeExpiryNotice,
        SearchInput: SearchInput,
        Save1stParty: Save1stParty,
        SaveWhere: SaveWhere,
        PasswordGenerator: PasswordGenerator
    },
    // generatorLaunch is set when the popup was opened to show the password generator (context menu
    // item or keyboard command): { canInsert, passwordRules } describe the page field it is for.
    // matchesLaunch is set when the popup was opened from a page's login field icon: its first match
    // gets the keyboard focus.
    props: ["matchedEntries", "frameId", "generatorLaunch", "matchesLaunch"],
    setup() {
        const { updateSaveState, updateSaveEntryResult } = useStore();
        return { updateSaveState, updateSaveEntryResult, removalNotice, upgradeNotice };
    },
    data: function () {
        return {
            // We can't use the Vuex property directly because when it changes it causes
            // the app to re-render from scratch, destroying the user input that triggered
            // the datestamp change. Instead we can watch for changes and only modify this
            // value in a set of circumstances that meet our requirements.
            // Also note that Chromium and Firefox extensions behave differently - Chrome
            // persists strings to represent the Date whereas Firefox persists a valid
            // Date object. Hence every place where this is used, you must wrap the
            // variable in a new Date(...) call before comparing against other Dates
            saveLastActiveAt: null,
            showSaveWhere: false,
            savedScrollTop: 0,
            displayWhereReason: null,
            preferredGroupUuid: "",

            cachedMatchedEntries: this.matchedEntries,

            // imported constants are only available in Vue if we assign them to data
            tooltipDelay: tooltipDelay,
            manualRecoveryPromptTimeMs: manualRecoveryPromptTimeMs,
            autoRecoveryTimeMs: autoRecoveryTimeMs,
            showPasswordGenerator: !!this.generatorLaunch,
            generatorOpenedByLaunch: !!this.generatorLaunch,
            pendingCopy: null as Promise<boolean> | null,
            lastSaveEntryResult: null
        };
    },
    computed: {
        ...mapState(useStore, [
            "showGeneratePasswordLink",
            "saveState",
            "showMatchedLogins",
            "showOpenKeePassButton",
            "connectionStatus",
            "connectionStatusDetail",
            "connected",
            "databaseIsOpen",
            "notifications",
            "showNotifications",
            "connectedWebsocket",
            "connectedKeeVaultDesktop",
            "saveEntryResult"
        ]),
        statusIconColour: function () {
            if (this.connected && this.databaseIsOpen) {
                return "green";
            } else if (this.connected) {
                return "orange";
            }
            return "red";
        },
        showSaveStart: function () {
            return new Date(this.saveLastActiveAt) > new Date(Date.now() - this.autoRecoveryTimeMs);
        },
        showSaveRecovery: function () {
            KeeLog.debug(`showSaveRecovery ${this.showSaveStart} : ${new Date(this.saveLastActiveAt)} ${new Date(Date.now() - this.manualRecoveryPromptTimeMs
            )} : ${new Date(this.saveLastActiveAt) > new Date(Date.now() - this.manualRecoveryPromptTimeMs)}`);
            return (
                !this.showSaveStart &&
                new Date(this.saveLastActiveAt) >
                new Date(Date.now() - this.manualRecoveryPromptTimeMs)
            );
        },
        showSearchPanel: function () {
            return this.databaseIsOpen && !this.showSaveStart;
        },
        hasSubmittedData: function () {
            return (this.saveState as SaveState)?.submittedData?.fields?.length > 0;
        },
        showSaveResult: function () {
            return this.lastSaveEntryResult && !this.showSaveStart;
        }
    },
    watch: {
        // Runs before the DOM updates so the position is captured before the hidden
        // search results cause the browser to clamp it.
        showSaveStart: {
            handler: function (show: boolean) {
                const el = (this.$refs.scrollContainer as any)?.$el as HTMLElement | undefined;
                if (!el) return;
                if (show) {
                    this.savedScrollTop = el.scrollTop;
                    this.$nextTick(() => {
                        el.scrollTop = 0;
                    });
                } else {
                    const top = this.savedScrollTop;
                    this.$nextTick(() => {
                        el.scrollTop = top;
                    });
                }
            },
            flush: "pre"
        },
        saveState: {
            handler: function (newState: SaveState, oldState: SaveState) {
                //TODO:f: For some reason the old and new state are always identical.
                // So we now always update the last active date but this may have
                // some side-effect we're yet to find. Perhaps the watch only
                // gets called as a response to a reflected message from the
                // background so it has already been changed locally.
                if (newState?.newEntry?.uuid !== oldState?.newEntry?.uuid) {
                    KeeLog.debug("savestate watch modified");
                } else {
                    KeeLog.debug("savestate watch not modified");
                }
                this.saveLastActiveAt = newState.lastActiveAt;
            },
            deep: true
        }
    },
    beforeUnmount: function () {
        if (insertResultListener) Port.raw?.onMessage.removeListener(insertResultListener);
    },
    mounted: async function () {
        // Asks once for the notice of the last automatic passkey upgrade (F4).
        requestUpgradeNotice(m => Port.postMessage(m));

        // The background answers an Insert with its result (see Action.InsertGeneratedPassword).
        insertResultListener = (m: AddonMessage) => {
            if (m.insertResult) (this.$refs.generator as any)?.insertFinished(m.insertResult);
        };
        Port.raw.onMessage.addListener(insertResultListener);

        this.saveLastActiveAt = this.saveState?.lastActiveAt;

        const discardRequired = this.handleLastSaveResult();

        // Clear the newEntry if it is beyond our maximum recovery time
        // This frees up memory but more importantly allows the watch for saveState to
        // set the appropriate last active datetime when the user attempts to re-edit
        // the same entry as most recently.
        if (
            discardRequired ||
            this.saveState?.lastActiveAt <=
            new Date(Date.now() - this.manualRecoveryPromptTimeMs)
        ) {
            KeeLog.debug("discarding upon mount");
            this.saveDiscard();
        }

        const favIcon = await getFaviconUrl();
        if (!favIcon?.favIconUrl) return;
        const favicon = await fetchFavicon(favIcon.favIconUrl);
        if (!favicon) return;

        const updatedSaveState = Object.assign({}, JSON.parse(JSON.stringify(this.saveState)));
        updatedSaveState.favicon = favicon;
        updatedSaveState.faviconPageUrl = favIcon.pageUrl;
        this.updateSaveState(updatedSaveState);
    },
    methods: {
        undoUpgradeNotice() {
            void runUndoUpgradeNotice(m => Port.postMessage(m));
        },
        openUpgradeInApp() {
            const notice = upgradeNotice.value;
            if (!notice) return;
            Port.postMessage({ loginEditor: { uuid: notice.entryUuid, DBfilename: notice.dbFileName } } as AddonMessage);
            window.close();
        },
        showOptions: () => {
            chrome.runtime.openOptionsPage();
            window.close();
        },
        saveStart: async function () {
            const currentTab = await getTargetTab();
            if (!currentTab) return;
            const entryTemplate = {
                URLs: [currentTab.url],
                title: currentTab.title,
                // A new entry never expires unless the user picks an expiry (see Save1stParty).
                expiryChange: { kind: "never" as const },
                fields: [
                    new Field({
                        name: DEFAULT_USERNAME_FIELD_NAME,
                        type: "text",
                        locators: [
                            new Locator({
                                type: "text"
                            })
                        ]
                    }),
                    new Field({
                        name: DEFAULT_PASSWORD_FIELD_NAME,
                        type: "password",
                        locators: [
                            new Locator({
                                type: "password"
                            })
                        ]
                    })
                ]
            };
            const ss = JSON.parse(JSON.stringify(this.saveState as SaveState));
            const updatedSaveState = Object.assign({}, ss);
            // Steps from a merged sign-in are written to a new entry only when the setting is on.
            // Updates never take steps (see supplementExistingEntry).
            updatedSaveState.newEntry = supplementEntryState(new Entry(entryTemplate), ss, undefined, {
                keepSubmittedSteps: configManager.current.writeSignInSteps === true
            });
            updatedSaveState.titleResetValue = updatedSaveState.newEntry.title;
            updatedSaveState.lastActiveAt = new Date();
            updatedSaveState.showURLMismatchWarning = false;
            KeeLog.debug("updating saveState");
            this.updateSaveState(updatedSaveState);
            //this.saveLastActiveAt = updatedSaveState.lastActiveAt;
        },
        // Drops the update offer and starts a new entry from the current tab (C8).
        saveAsNew: async function () {
            const ss = JSON.parse(JSON.stringify(this.saveState as SaveState));
            this.updateSaveState(withoutUpdateTarget(ss));
            await this.saveStart();
        },
        saveRecover: function () {
            const ss = JSON.parse(JSON.stringify(this.saveState as SaveState));
            const updatedSaveState = Object.assign({}, ss);
            updatedSaveState.lastActiveAt = new Date();
            this.updateSaveState(updatedSaveState);

            // Normally we ignore active datetime changes but user has explicitly requested this
            this.saveLastActiveAt = updatedSaveState.lastActiveAt;
        },
        saveDiscard: function () {
            const ss = JSON.parse(JSON.stringify(this.saveState as SaveState));
            const updatedSaveState = Object.assign({}, ss);
            updatedSaveState.newEntry = new Entry({});
            updatedSaveState.titleResetValue = null;
            updatedSaveState.lastActiveAt = null;
            updatedSaveState.showURLMismatchWarning = false;
            updatedSaveState.favicon = null;
            updatedSaveState.faviconPageUrl = null;
            this.updateSaveState(updatedSaveState);
            //this.saveLastActiveAt = updatedSaveState.lastActiveAt;
        },
        saveWhere: function (displayWhereReason: string, preferredGroupUuid: string) {
            this.displayWhereReason = displayWhereReason;
            this.preferredGroupUuid = preferredGroupUuid;
            this.showSaveWhere = true;
        },
        showHelp: async () => {
            await createTabNearTarget({ url: "https://www.kee.pm/help" });
            window.close();
        },
        openKeeVault: async function () {
            KeeLog.debug("open Kee Vault requested");
            if (this.connectedKeeVaultDesktop) {
                // The background focuses the desktop app, or falls back to the web app if it can't
                Port.postMessage({ action: Action.OpenKeeVault });
                window.close();
                return;
            }
            const vaultTabs = await chrome.tabs.query({
                url: [
                    "https://keevault.pm/*",
                    "https://app-beta.kee.pm/*",
                    "https://app-dev.kee.pm/*"
                ]
            });
            if (vaultTabs && vaultTabs[0]) {
                chrome.tabs.update(vaultTabs[0].id, { active: true });
                chrome.windows.update(vaultTabs[0].windowId, { focused: true });
            } else {
                await createTabNearTarget({
                    url: "https://keevault.pm/",
                    active: true
                });
            }
            window.close();
        },
        openKeePass: function () {
            KeeLog.debug("open KeePass requested");
            if (this.connectedWebsocket) {
                Port.postMessage({ action: Action.OpenKeePass });
            } else {
                KeeLog.info("KeePass no longer connected so taking no action");
            }
            window.close();
        },
        handleLastSaveResult: function () {
            const lastResult = this.saveEntryResult as SaveEntryResult;

            if (!lastResult?.result) return false;

            if (lastResult.result === "created" || lastResult.result === "updated") {
                if (!configManager.current.hideConfirmationAfterSave) {
                    this.lastSaveEntryResult = lastResult;
                }
                this.updateSaveEntryResult({
                    result: null,
                    receivedAt: new Date()
                } as SaveEntryResult);
                return true;
            } else {
                this.updateSaveEntryResult({
                    result: null,
                    receivedAt: new Date()
                } as SaveEntryResult);
                return false;
            }
        },
        // The payload is only set when the user finished with a password (inserted or copied it),
        // not when they closed the generator.
        passwordGeneratorClosed: async function (payload) {
            this.showPasswordGenerator = false;
            // The popup was opened just for this, so there is nothing else to do in it. Closing the
            // popup abandons a copy that is still under way, so wait for it.
            if (payload?.value && this.generatorOpenedByLaunch) {
                await this.pendingCopy;
                window.close();
            }
        },
        // The generator does not wait for the copy itself, so the promise is kept for when it closes.
        copyToClipboard: function (payload) {
            if (payload?.value) this.pendingCopy = copyStringToClipboard(payload.value);
            return this.pendingCopy;
        },
        prefEntryToggle: async function (payload: any) {
            if (payload?.uuid) {
                const currentTab = await getTargetTab();
                if (!currentTab) return;
                const url = new URL(currentTab.url);
                url.hostname = punycode.toUnicode(url.hostname);
                configManager.togglePreferredEntryUuid(payload.uuid, url.href);
                const conf = configManager.siteConfigFor(url.href);
                this.cachedMatchedEntries = this.cachedMatchedEntries.map(me => {
                    me.isPreferredMatch = conf.preferredEntryUuid === me.uuid ? true : false;
                    return me;
                });
                Port.postMessage({ action: Action.DetectForms } as AddonMessage);
                // hacky, but changing the cachedMatchedEntries value does not appear to trigger
                // any reactive behaviour a couple of components down at the actual checkbox
                // so closing the window avoids user seeing out of date information.
                window.close();
            }
        },
        openFullEntryEditor: function () {
            Port.postMessage({
                loginEditor: {
                    uuid: this.lastSaveEntryResult.uuid,
                    DBfilename: this.lastSaveEntryResult.fileName
                }
            } as AddonMessage);
            this.lastSaveEntryResult = null;
            window.close();
        }
    }
};
</script>

<style>
.text-truncate{white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}

.app_height {
    max-height: calc(570px - var(--v-layout-bottom) - var(--v-layout-top));
    min-height: calc(570px - var(--v-layout-bottom) - var(--v-layout-top));
    height: calc(570px - var(--v-layout-bottom) - var(--v-layout-top));
}

.pulse-button {
    animation: pulse 0.5s 2 cubic-bezier(0.45, 0.05, 0.55, 0.95) 0.25s reverse;
}

@keyframes pulse {
    0% {
        opacity: 1;
        transform: scale(1);
    }

    25% {
        opacity: 1;
        transform: scale(1.25);
    }

    50% {
        opacity: 1;
        transform: scale(1);
    }

    75% {
        opacity: 1;
        transform: scale(0.8);
    }

    100% {
        opacity: 1;
        transform: scale(1);
    }
}
</style>
