<template>
    <v-app>
        <v-main>
            <v-container class="pa-4" style="max-width: 480px;">
                <v-card variant="flat" class="pa-4">
                    <p v-if="snap.phase === 'connecting'" class="text-body-medium">{{ text("network_auth_loading") }}</p>
                    <p v-else-if="snap.phase === 'closed'" class="text-body-medium">{{ text("network_auth_disconnected") }}</p>

                    <template v-else-if="context">
                        <h1 class="text-h6 mb-3">{{ text("network_authentication") }}</h1>

                        <div class="text-body-small text-medium-emphasis">
                            {{ text(context.isProxy ? "network_auth_proxy_label" : "network_auth_site_label") }}
                        </div>
                        <p class="text-body-medium font-weight-bold text-break mb-2">{{ headline }}</p>

                        <template v-if="context.isProxy">
                            <div class="text-body-small text-medium-emphasis">{{ text("network_auth_destination_label") }}</div>
                            <p class="text-body-medium text-break mb-2">{{ destination }}</p>
                        </template>

                        <template v-if="realm !== ''">
                            <div class="text-body-small text-medium-emphasis">{{ text("network_auth_realm_label") }}</div>
                            <p class="text-body-medium text-break mb-2">{{ realm }}</p>
                        </template>

                        <v-alert v-if="warning" type="warning" variant="tonal" density="compact" class="mb-2 text-body-small">
                            {{ warning }}
                        </v-alert>
                        <v-alert v-if="context.rejected" type="error" variant="tonal" density="compact" class="mb-2 text-body-small">
                            {{ text("network_auth_rejected") }}
                        </v-alert>
                        <p v-if="context.requestCount > 1" class="text-body-small mb-2">{{ requestCountText }}</p>

                        <template v-if="context.mode === 'locked'">
                            <p class="text-body-medium mb-2">{{ text("network_auth_locked") }}</p>
                            <div v-if="context.unlocking" class="d-flex align-center ga-2 mb-2">
                                <v-progress-circular indeterminate size="20" width="2" />
                                <span class="text-body-small">{{ text("network_auth_unlocking") }}</span>
                            </div>
                            <v-btn color="primary" variant="flat" density="compact" :disabled="!snap.canUnlock" @click="unlock">
                                {{ text("network_auth_unlock") }}
                            </v-btn>
                        </template>

                        <p v-if="context.mode === 'manual'" class="text-body-medium mb-2">{{ text("network_auth_no_match") }}</p>

                        <p v-if="context.mode === 'choose'" class="text-body-medium mb-2">{{ text("network_auth_choose_prompt") }}</p>

                        <div ref="listEl">
                            <v-card
                                v-for="row in rows"
                                :key="row.index"
                                variant="outlined"
                                density="compact"
                                class="kee-network-auth-row mb-2"
                                role="button"
                                tabindex="0"
                                :aria-disabled="snap.canChoose ? 'false' : 'true'"
                                :style="{ opacity: snap.canChoose ? 1 : 0.6, cursor: snap.canChoose ? 'pointer' : 'default' }"
                                @click="pick(row.index, $event)"
                                @keydown="onRowKey($event, row.index)"
                            >
                                <v-card-text class="d-flex align-center ga-2 pa-2">
                                    <img v-if="row.iconSrc" :src="row.iconSrc" alt="" width="16" height="16" />
                                    <div class="flex-grow-1 text-break">
                                        <div class="text-body-medium font-weight-bold">{{ row.title }}</div>
                                        <div class="text-body-small">{{ row.username || noUsername }}</div>
                                        <div v-if="row.location !== ''" class="text-body-small text-medium-emphasis">{{ row.location }}</div>
                                    </div>
                                </v-card-text>
                            </v-card>
                        </div>

                        <p v-if="ready && !snap.armed" class="text-body-small text-medium-emphasis mt-3">
                            {{ text("network_auth_arming_hint") }}
                        </p>

                        <form v-if="formVisible" class="mt-3" novalidate @submit.prevent="submitLogin">
                            <v-text-field
                                ref="usernameField"
                                v-model="username"
                                :label="text('network_auth_username')"
                                name="kee-network-auth-username"
                                autocomplete="off"
                                autocapitalize="off"
                                spellcheck="false"
                                density="compact"
                                variant="outlined"
                            />
                            <v-text-field
                                v-model="password"
                                :label="text('network_auth_password')"
                                name="kee-network-auth-password"
                                :type="revealed ? 'text' : 'password'"
                                autocomplete="off"
                                density="compact"
                                variant="outlined"
                                :append-inner-icon="revealed ? 'mdi-eye-off' : 'mdi-eye'"
                                @click:append-inner="revealed = !revealed"
                            />
                            <v-checkbox
                                v-if="saveLabel !== null"
                                v-model="save"
                                density="compact"
                                hide-details
                                class="mb-2"
                                :label="saveCheckboxLabel"
                            />
                            <div class="d-flex ga-2 justify-end">
                                <v-btn variant="text" density="compact" @click="useBrowser">{{ text("network_auth_use_browser_prompt") }}</v-btn>
                                <v-btn type="submit" color="primary" variant="flat" density="compact" :disabled="!canSubmit">
                                    {{ text("network_auth_submit") }}
                                </v-btn>
                            </div>
                        </form>

                        <div v-if="ready && context.mode === 'choose' && !formOpen" class="mt-4">
                            <v-btn variant="text" density="compact" @click="formOpen = true">{{ text("network_auth_enter_manually") }}</v-btn>
                        </div>

                        <div v-if="ready && context.mode === 'locked'" class="mt-4">
                            <v-btn variant="text" density="compact" @click="useBrowser">{{ text("network_auth_enter_manually") }}</v-btn>
                            <p class="text-body-small text-medium-emphasis mt-1">{{ text("network_auth_enter_manually_hint") }}</p>
                        </div>
                    </template>

                </v-card>
            </v-container>
        </v-main>
    </v-app>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { $STR, $STRF } from "~/common/DollarPolyfills";
import type { NetworkAuthContext } from "../common/networkAuthMessages";
import type { NetworkAuthSession, NetworkAuthSnapshot } from "./networkAuthSession";
import { embeddedWarning, entryRows, headlineHost, saveTargetName } from "./networkAuthView";
import { sanitiseForDisplay } from "../common/displaySanitise";

const props = defineProps<{ session: NetworkAuthSession }>();

const snap = shallowRef<NetworkAuthSnapshot>(props.session.snapshot());
const unsubscribe = props.session.subscribe(next => {
    snap.value = next;
});
onBeforeUnmount(unsubscribe);

// Fixed strings come from the locale file; the page's and the server's values are only ever text.
const text = (key: string): string => $STR(key);

const context = computed<NetworkAuthContext | null>(() => snap.value.context);
const ready = computed(() => snap.value.phase === "ready");
const rows = computed(() => (context.value ? entryRows(context.value) : []));
const headline = computed(() => (context.value ? headlineHost(context.value) : ""));
const destination = computed(() => (context.value ? sanitiseForDisplay(context.value.url, 2048) : ""));
const realm = computed(() => (context.value ? sanitiseForDisplay(context.value.realm, 256) : ""));
const noUsername = computed(() => "[" + text("noUsername_partial_tip") + "]");
const requestCountText = computed(() => $STRF("network_auth_request_count", [String(context.value?.requestCount ?? 1)]));
const warning = computed(() => {
    if (!context.value) return "";
    const found = embeddedWarning(context.value);
    return found ? $STRF(found.key, found.subs) : "";
});

// The login form shows at once for a manual context. In a choose context it opens from the footer.
const formOpen = ref(false);
const formVisible = computed(() => ready.value && (context.value?.mode === "manual" || (context.value?.mode === "choose" && formOpen.value)));

// Typed login state. The password lives only in this ref, is passed once to the session on submit,
// and is cleared straight after. It is never logged, stored or put in a URL.
const username = ref("");
const password = ref("");
const save = ref(true);
const revealed = ref(false);
const canSubmit = computed(() => snap.value.canSubmitManual && (username.value !== "" || password.value !== ""));
const saveLabel = computed(() => (context.value ? saveTargetName(context.value) : null));
const saveCheckboxLabel = computed(() => (saveLabel.value !== null ? $STRF("network_auth_save_in", [saveLabel.value]) : ""));

// Keyboard focus goes to the first login when the choices appear (nextTick: the cards exist), and to
// the username field when the form opens.
const listEl = shallowRef<HTMLElement | null>(null);
const usernameField = shallowRef<{ focus(): void } | null>(null);
const rowKey = computed(() => (ready.value && context.value?.mode === "choose" ? rows.value.map(r => r.index).join(",") : ""));
watch(
    rowKey,
    async key => {
        if (key === "") return;
        await nextTick();
        rowElements()[0]?.focus();
    },
    { immediate: true }
);
watch(formVisible, async visible => {
    if (!visible) return;
    await nextTick();
    usernameField.value?.focus();
});

function rowElements(): HTMLElement[] {
    return Array.from(listEl.value?.querySelectorAll<HTMLElement>(".kee-network-auth-row") ?? []);
}

function pick(index: number, event: Event): void {
    props.session.choose(index, event);
}

// Enter and Space choose. Arrow keys move between the logins.
function onRowKey(event: KeyboardEvent, index: number): void {
    const elements = rowElements();
    const current = elements.indexOf(event.currentTarget as HTMLElement);
    switch (event.key) {
        case "Enter":
        case " ":
            event.preventDefault();
            props.session.choose(index, event);
            break;
        case "ArrowDown":
            event.preventDefault();
            elements[current + 1]?.focus();
            break;
        case "ArrowUp":
            event.preventDefault();
            elements[current - 1]?.focus();
            break;
    }
}

function unlock(event: Event): void {
    props.session.requestUnlock(event);
}

function submitLogin(event: Event): void {
    props.session.submitManual(username.value, password.value, save.value, event);
    password.value = "";
}

function useBrowser(): void {
    props.session.useBrowserPrompt();
}
</script>
