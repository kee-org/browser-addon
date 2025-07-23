<template>
    <v-app>
        <v-main>
            <v-container class="pa-4" style="max-width: 480px;">
                <v-card variant="flat" class="pa-4">
                    <p v-if="snap.phase === 'connecting'" class="text-body-medium">{{ text("passkey_consent_loading") }}</p>
                    <p v-else-if="snap.phase === 'closed'" class="text-body-medium">{{ text("passkey_consent_disconnected") }}</p>

                    <template v-else-if="context">
                        <h1 class="text-h6 mb-3">{{ text(headingKey) }}</h1>

                        <div class="text-body-small text-medium-emphasis">{{ text("passkey_consent_site_label") }}</div>
                        <v-chip size="small" variant="tonal" prepend-icon="mdi-lock" class="mb-1">{{ text("passkey_consent_secure") }}</v-chip>
                        <p class="text-body-medium font-weight-bold text-break mb-3">{{ context.origin }}</p>

                        <div class="text-body-small text-medium-emphasis">{{ text("passkey_consent_rpid_label") }}</div>
                        <p class="text-body-medium font-weight-bold text-break mb-2">{{ context.rpId }}</p>
                        <v-alert v-if="context.idn" type="warning" variant="tonal" density="compact" class="mb-2 text-body-small">
                            {{ text("passkey_consent_idn_warning") }}
                        </v-alert>
                        <p v-if="parentLine" class="text-body-small mb-2">{{ tf("passkey_consent_parent_domain", [context.rpId]) }}</p>

                        <div v-if="siteLines.length > 0" class="text-body-small mb-3">
                            <div class="text-medium-emphasis">{{ text("passkey_consent_from_site") }}</div>
                            <div v-for="line in siteLines" :key="line.key" class="text-break">{{ line.text }}</div>
                        </div>

                        <p v-if="excluded" class="text-body-medium mb-2">{{ text("passkey_consent_excluded_message") }}</p>

                        <template v-else-if="isCreate">
                            <p v-if="databases.length > 1" class="text-body-medium mb-2">{{ text("passkey_consent_create_prompt") }}</p>
                            <v-radio-group
                                v-if="databases.length > 1"
                                :model-value="snap.choice"
                                density="compact"
                                hide-details
                                :disabled="snap.phase !== 'ready'"
                                @update:model-value="choose"
                            >
                                <v-radio v-for="db in databases" :key="db.index" :value="db.index" :label="db.name" density="compact" />
                            </v-radio-group>
                            <p v-else-if="databases.length === 1" class="text-body-small">{{ tf("passkey_consent_saving_to", [databases[0].name]) }}</p>
                        </template>

                        <template v-else>
                            <p class="text-body-medium mb-2">{{ text("passkey_consent_get_prompt") }}</p>
                            <v-radio-group
                                :model-value="snap.choice"
                                density="compact"
                                hide-details
                                :disabled="snap.phase !== 'ready'"
                                @update:model-value="choose"
                            >
                                <v-radio v-for="c in candidates" :key="c.index" :value="c.index" density="compact">
                                    <template #label>
                                        <div>
                                            <div class="text-body-small font-weight-bold">
                                                {{ tf("passkey_consent_candidate_title_user", [c.title, c.username || text("passkey_consent_no_username")]) }}
                                            </div>
                                            <div class="text-body-small text-medium-emphasis">
                                                {{ tf("passkey_consent_candidate_detail", [c.dbName, c.groupPath, c.created]) }}
                                            </div>
                                        </div>
                                    </template>
                                </v-radio>
                            </v-radio-group>
                        </template>

                        <p v-if="snap.phase === 'ready' && !snap.armed" class="text-body-small text-medium-emphasis mt-3">
                            {{ text("passkey_consent_arming_hint") }}
                        </p>
                    </template>

                    <p v-if="snap.phase === 'signing'" class="text-body-medium mt-3">{{ text("passkey_consent_signing") }}</p>
                    <p v-else-if="snap.phase === 'done'" class="text-body-medium mt-3">{{ text("passkey_consent_done") }}</p>
                    <p v-else-if="snap.phase === 'error'" class="text-body-medium mt-3">{{ text("passkey_consent_error") }}</p>

                    <div v-if="snap.phase === 'ready' || snap.phase === 'error'" class="d-flex flex-wrap justify-end ga-2 mt-4">
                        <template v-if="snap.phase === 'ready'">
                            <v-btn ref="cancelButton" variant="text" density="compact" @click="cancel">{{ text("passkey_consent_cancel") }}</v-btn>
                            <v-btn v-if="!excluded" variant="outlined" density="compact" @click="useBrowser">
                                {{ text("passkey_consent_use_browser") }}
                            </v-btn>
                            <v-btn color="primary" variant="flat" density="compact" :disabled="!snap.approvable" @click="approve">
                                {{ primaryLabel }}
                            </v-btn>
                        </template>
                        <template v-else>
                            <v-btn variant="text" density="compact" @click="cancel">{{ text("passkey_consent_close") }}</v-btn>
                            <v-btn color="primary" variant="flat" density="compact" @click="useBrowser">
                                {{ text("passkey_consent_try_browser") }}
                            </v-btn>
                        </template>
                    </div>
                </v-card>
            </v-container>
        </v-main>
    </v-app>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { $STR, $STRF } from "~/common/DollarPolyfills";
import { DialogAction, Op } from "../passkeys/messages";
import type { ConsentSnapshot, PasskeyConsentSession } from "./passkeyConsentSession";
import { headingKeyFor, candidateRows, databaseRows, showsParentDomainLine, siteValues } from "./passkeyConsentView";

const props = defineProps<{ session: PasskeyConsentSession }>();

const snap = shallowRef<ConsentSnapshot>(props.session.snapshot());
const unsubscribe = props.session.subscribe(next => {
    snap.value = next;
});
onBeforeUnmount(unsubscribe);

// Fixed strings come from the locale file; the page's and the server's values are only ever text.
const text = (key: string): string => $STR(key);
const tf = (key: string, subs: string[]): string => $STRF(key, subs);

const context = computed(() => snap.value.context);
const excluded = computed(() => context.value?.excluded === true);
const isCreate = computed(() => context.value?.op === Op.Create);
const headingKey = computed(() => (context.value ? headingKeyFor(context.value) : "passkey_consent_loading"));
const parentLine = computed(() => (context.value ? showsParentDomainLine(context.value) : false));
const databases = computed(() => (context.value ? databaseRows(context.value) : []));
const candidates = computed(() => (context.value ? candidateRows(context.value) : []));
const primaryLabel = computed(() => {
    if (excluded.value) return text("passkey_consent_ok");
    return isCreate.value ? text("passkey_consent_save") : text("passkey_consent_sign_in");
});
const siteLines = computed(() => {
    if (!context.value) return [];
    const labels: Record<string, string> = {
        site: "passkey_consent_site_name",
        account: "passkey_consent_account_name",
        displayName: "passkey_consent_display_name"
    };
    return siteValues(context.value).map(v => ({ key: v.field, text: tf(labels[v.field], [v.value]) }));
});

// Initial keyboard focus goes to Cancel once the buttons exist (11.3 clause 3).
const cancelButton = ref<{ $el?: HTMLElement } | null>(null);
watch(
    () => snap.value.phase,
    async phase => {
        if (phase !== "ready") return;
        await nextTick();
        cancelButton.value?.$el?.focus?.();
    },
    { immediate: true }
);

function choose(value: unknown): void {
    props.session.choose(typeof value === "number" ? value : null);
}

// Each button sends one decision. The event's isTrusted flag travels with it (11.3 clause 4).
function cancel(event: Event): void {
    props.session.decide(DialogAction.Cancel, event);
}

function useBrowser(event: Event): void {
    props.session.decide(DialogAction.UseBrowser, event);
}

function approve(event: Event): void {
    props.session.decide(DialogAction.Approve, event);
}
</script>
