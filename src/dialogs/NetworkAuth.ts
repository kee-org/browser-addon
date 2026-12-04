// Entry point of the network auth window (the HTTP auth and proxy login chooser). An extension page
// that is not web accessible. It connects the networkAuthDialog port itself, with the one-time token
// from the URL fragment, which is removed from the address bar straight away. It does not use the
// Port singleton, or the Pinia store.

import "../styles";
import { createApp } from "vue";
import { createVuetify } from "vuetify";
import * as components from "vuetify/components";
import * as directives from "vuetify/directives";
import { $STR } from "~/common/DollarPolyfills";
import { configManager } from "../common/ConfigManager";
import { NETWORK_AUTH_PORT_NAME } from "../common/networkAuthMessages";
import KeeNetworkAuth from "./KeeNetworkAuth.vue";
import { NetworkAuthSession, type DialogHost } from "./networkAuthSession";
import { takeTokenFromLocation } from "./passkeyConsentState";

function browserHost(): DialogHost {
    return {
        now: () => performance.now(),
        schedule: (ms, run) => {
            window.setTimeout(run, ms);
        },
        setInterval: (ms, run) => {
            window.setInterval(run, ms);
        },
        hasFocus: () => document.hasFocus(),
        isVisible: () => document.visibilityState === "visible"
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

function listenForFocus(session: NetworkAuthSession): void {
    window.addEventListener("focus", () => session.onFocusFacts());
    window.addEventListener("blur", () => session.onBlur());
    document.addEventListener("visibilitychange", () => session.onFocusFacts());
    // Escape means "use the browser's own login prompt", which needs no arming.
    window.addEventListener("keydown", event => {
        if (event.key === "Escape") session.useBrowserPrompt();
    });
}

async function start(): Promise<void> {
    document.title = $STR("network_auth_window_title");
    const token = takeTokenFromLocation(window.location, window.history);
    if (token === null) {
        // Without a token the background cannot bind this window, so there is nothing to show.
        window.close();
        return;
    }
    const port = chrome.runtime.connect({ name: NETWORK_AUTH_PORT_NAME });
    const session = new NetworkAuthSession(port, browserHost());
    session.start(token);
    listenForFocus(session);
    // The background closes the window after a decision. If the port drops after one was sent, close
    // the window here as well, in case the background has gone.
    port.onDisconnect.addListener(() => {
        if (session.snapshot().phase === "done") window.close();
    });

    await configManager.load();
    const vuetify = createVuetify({
        components,
        directives,
        // Vuetify 4 no longer uppercases button text by default; keep the Vuetify 3 appearance.
        defaults: { VBtn: { class: "text-uppercase" } },
        theme: createTheme()
    });
    createApp(KeeNetworkAuth, { session }).use(vuetify).mount("#main");
}

void start();
