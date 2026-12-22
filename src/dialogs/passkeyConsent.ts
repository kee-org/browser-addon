// Entry point of the passkey consent window (PASSKEYS_PLAN 11.1, F-01). An extension page that is not
// web accessible. It connects the passkeyDialog port itself, with the one-time token from the URL
// fragment, which is removed from the address bar straight away. It does not use the Port singleton,
// or the Pinia store.

import "../styles";
import { createApp } from "vue";
import { createVuetify } from "vuetify";
import * as components from "vuetify/components";
import * as directives from "vuetify/directives";
import { $STR } from "~/common/DollarPolyfills";
import { configManager } from "../common/ConfigManager";
import KeePasskeyConsent from "./KeePasskeyConsent.vue";
import { DialogAction } from "../passkeys/messages";
import { PasskeyConsentSession, PORT_NAME, type ConsentHost } from "./passkeyConsentSession";
import { takeTokenFromLocation } from "./passkeyConsentState";

function browserHost(): ConsentHost {
    return {
        now: () => performance.now(),
        schedule: (ms, run) => {
            window.setTimeout(run, ms);
        },
        setInterval: (ms, run) => {
            window.setInterval(run, ms);
        },
        hasFocus: () => document.hasFocus(),
        isVisible: () => document.visibilityState === "visible",
        closeWindow: () => window.close()
    };
}

function createTheme() {
    return {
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
    };
}

function listenForFocus(session: PasskeyConsentSession): void {
    window.addEventListener("focus", () => session.onFocusFacts());
    window.addEventListener("blur", () => session.onBlur());
    document.addEventListener("visibilitychange", () => session.onFocusFacts());
    // Escape is Cancel. Enter activates the focused button, and initial focus is on Cancel (11.3).
    window.addEventListener("keydown", event => {
        if (event.key === "Escape") session.decide(DialogAction.Cancel, event);
    });
}

async function start(): Promise<void> {
    document.title = $STR("passkey_consent_window_title");
    const token = takeTokenFromLocation(window.location, window.history);
    if (token === null) {
        // Without a token the background cannot bind this window, so there is nothing to show.
        window.close();
        return;
    }
    const port = chrome.runtime.connect({ name: PORT_NAME });
    const session = new PasskeyConsentSession(port, browserHost());
    session.start(token);
    listenForFocus(session);

    await configManager.load();
    const vuetify = createVuetify({
        components,
        directives,
        // Vuetify 4 no longer uppercases button text by default; keep the Vuetify 3 appearance.
        defaults: { VBtn: { class: "text-uppercase" } },
        theme: createTheme()
    });
    createApp(KeePasskeyConsent, { session }).use(vuetify).mount("#main");
}

void start();
