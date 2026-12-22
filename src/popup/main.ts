import { App as VueApp, createApp, h } from "vue";
import { createVuetify } from "vuetify";
import App from "./App.vue";
import useStore, { KeeStore } from "../store";
import { KeeLog } from "../common/Logger";
import { configManager } from "../common/ConfigManager";
import { AddonMessage } from "../common/AddonMessage";
import { Port } from "../common/port";
import { setTargetTabId } from "./targetTab";
import { createPinia } from "pinia";
import { Action } from "../common/Action";
import { deliverFindMatchesResult } from "./updateTarget";
import { deliverSiteEntryDetails } from "./siteEntryDetails";
import { deliverChangePasswordResult } from "./changePasswordFlow";
import { deliverRemovePasskeyResult } from "./removePasskeyFlow";
import { deliverUpgradeNotice } from "./upgradeNoticeFlow";
import "../styles";
import * as components from "vuetify/components";
import * as directives from "vuetify/directives";
import { IPCPiniaPlugin } from "../common/IPCPiniaPlugin";

const piniaInstance = createPinia();
let vueApp: VueApp<Element>;
let store: KeeStore;

async function start() {
    await configManager.load();
    KeeLog.debug("popup starting");
    KeeLog.attachConfig(configManager.current);
    Port.startup("browserPopup");

    Port.raw.onMessage.addListener(function (m: AddonMessage) {
        KeeLog.debug("In browser popup script, received message from background script.");

        if (m.initialState) {
            setTargetTabId(m.targetTabId);
            // The floating popup's one-time launch token (?floating=...) has done its job once the
            // background has answered, so it does not stay in the page's URL
            if (location.search) {
                try {
                    history.replaceState(null, "", location.pathname);
                } catch {
                    // Not essential
                }
            }

        try {
            vueApp = createApp({
                mounted: function () {
                    // Needed by the password generator. Only the generator reads the answer, so
                    // this can wait until after the popup app has rendered.
                    Port.postMessage({
                        action: Action.GetPasswordProfiles,
                        passwordRules: m.generatorLaunch?.passwordRules
                    });
                },
                render: () => h(App, {
                        matchedEntries: !m.entries ? null : m.entries,
                        frameId: m.frameId,
                        generatorLaunch: m.generatorLaunch,
                        matchesLaunch: !!m.matchesLaunch
                })
            });

            const vuetify = createVuetify({
                components,
                directives,
                // Vuetify 4 no longer uppercases button text by default; keep the Vuetify 3 appearance
                defaults: {
                    VBtn: { class: "text-uppercase" }
                },
                theme: {
                    defaultTheme: configManager.activeTheme,
                    themes: {
                        dark: {
                            dark: true,
                            colors: {
                                primary: "#1a466b",
                                secondary: "#ABB2BF",
                                tertiary: "#e66a2b",
                                error: "#C34034",
                                info: "#2196F3",
                                success: "#4CAF50",
                                warning: "#FFC107"
                            }
                        },
                        light: {
                            dark: false,
                            colors: {
                                primary: "#1a466b",
                                secondary: "#13334e",
                                tertiary: "#e66a2b",
                                error: "#C34034",
                                info: "#2196F3",
                                success: "#4CAF50",
                                warning: "#FFC107"
                            }
                        }
                    }
                }
            });
            piniaInstance.use(IPCPiniaPlugin);
            vueApp.use(vuetify);
            vueApp.use(piniaInstance);
            vueApp.config.globalProperties.$chrome = chrome;
            vueApp.config.globalProperties.$i18n = chrome.i18n.getMessage;
            store = useStore();

            store.$patch(m.initialState);

            vueApp.mount("#main");
            //TODO:f: Sometimes popup size is wrong initially. Possibly only when in dev
            // mode and it's much slower to load everything? In any case, might be
            // affected by timing of when we mount the main app to the popup DOM
            // Each time I've seen it, it's an extra 16px right and bottom.
            // (footer padding = 8px each side; extra width and height = 16px.
            // I changed default from 16px 8px so height is unchanged.)

            // This maybe could be moved to onMounted once all vuex state is changed before this popup is opened.
            window.setTimeout(() => {
                window.focus();
                // A popup opened from a page field icon keeps the keyboard focus on its first match.
                const sb = $("#searchBox");
                if (sb && !m.matchesLaunch) sb.focus();
                window.scrollTo(0, 0);
            }, 50);
        } catch (e) {
            KeeLog.error("Failed to create user interface.", e);
        }
        }
        if (m.mutation) {
            store.onRemoteMessage(Port.raw, m.mutation);
            return;
        }

        // Expanding an entry in the "Possible matches for this site" section asks for its details too.
        if (m.findMatchesResult) {
            deliverSiteEntryDetails(JSON.parse(JSON.stringify(m.findMatchesResult)));
        }

        // An empty answer means the entry no longer exists, so there is nothing to store.
        if (store?.connected && m.findMatchesResult?.length) {
            store.updateSearchResultWithFullDetails(
                JSON.parse(JSON.stringify(m.findMatchesResult[0]))
            );
        }

        // Answers a pending "update existing entry" lookup (see updateTarget.ts), if there is one.
        if (m.findMatchesResult) {
            deliverFindMatchesResult(JSON.parse(JSON.stringify(m.findMatchesResult)));
        }

        // Answers the "Change password" button's lookup (see changePasswordFlow.ts).
        if (m.changePasswordResult) {
            deliverChangePasswordResult(JSON.parse(JSON.stringify(m.changePasswordResult)));
        }

        // Answers the passkey panel's "Remove passkey" request (see removePasskeyFlow.ts).
        if (m.removePasskeyResult) {
            deliverRemovePasskeyResult(JSON.parse(JSON.stringify(m.removePasskeyResult)));
        }

        // The notice of the last automatic passkey upgrade (F4), handed out once.
        if (m.passkeyUpgradeNotice) {
            deliverUpgradeNotice(JSON.parse(JSON.stringify(m.passkeyUpgradeNotice)));
        }
    });

    KeeLog.info("popup ready");
}

(async () => {
    await start();
})();
