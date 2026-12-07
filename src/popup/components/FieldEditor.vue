<template>
    <v-row v-if="field.type === 'password' || field.type === 'text'">
        <v-col>
            <v-chip v-if="showStep && stepNumber" size="x-small" label variant="tonal" class="mb-2">
                {{ $i18n("signin_step", [String(stepNumber)]) }}
            </v-chip>
            <v-text-field
                :label="label"
                :model-value="field.value"
                color="secondary"
                variant="filled"
                density="comfortable"
                hide-details="auto"
                :type="renderType"
                :disabled="marked"
                :class="{ 'kee-field-marked': marked }"
                :messages="marked ? [$i18n('field_will_be_removed')] : []"
                @update:model-value="valueChanged"
                @focus="onFocus"
                @blur="onBlur"
            >
                <template #append>
                    <template v-if="marked">
                        <v-btn size="x-small" icon class="ml-1" :aria-label="$i18n('undo_field_removal')" @click="unmarkClicked">
                            <mdi-undo scale="175"/>
                            <v-tooltip activator="parent" location="top">{{ $i18n("undo_field_removal") }}</v-tooltip>
                        </v-btn>
                    </template>
                    <template v-else>
                        <v-slide-x-transition>
                            <v-btn v-if="focussed && resettable" size="x-small" icon class="ml-1" @click="reset">
                                <mdi-undo scale="175"/>
                            </v-btn>
                        </v-slide-x-transition>
                        <v-btn
                            v-if="field.type === 'password'"
                            size="x-small"
                            icon
                            class="ml-1"
                            @click="revealed = !revealed"
                        >
                            <mdi-eye v-if="revealed" scale="175"/>
                            <mdi-eye-off v-if="!revealed" scale="175"/>
                        </v-btn>
                        <v-btn
                            v-if="field.type === 'password'"
                            size="x-small"
                            icon
                            class="ml-1"
                            @click="showPasswordGenerator = true"
                        >
                            <mdi-flash  scale="175"/>
                        </v-btn>
                        <v-btn
                            v-if="removable"
                            size="x-small"
                            icon
                            class="ml-1"
                            :aria-label="$i18n('delete')"
                            @click="markClicked"
                        >
                            <mdi-delete scale="175" />
                        </v-btn>
                    </template>
                </template>
            </v-text-field>
            <PasswordGenerator
                v-if="showPasswordGenerator"
                @dialog-closed="passwordGeneratorClosed"
                @copy-to-clipboard="copyToClipboard"
            />
        </v-col>
    </v-row>
</template>

<style scoped>
/* Strikes through the marked field's text. The input is the element that holds the text. */
.kee-field-marked :deep(input) {
    text-decoration: line-through;
}
</style>

<script lang="ts">
import { Field } from "../../common/model/Field";
import PasswordGenerator from "../../common/components/PasswordGenerator.vue";
import { copyStringToClipboard } from "../../common/copyStringToClipboard";
import { KeeLog } from "~/common/Logger";
import { fieldStepNumber } from "../stepMarker";

export default {
    components: {
        PasswordGenerator
    },
    // removable: false for the username and password, which the editor never lets the user remove.
    props: ["field", "showStep", "removable"],
    emits: ["field-value-changed", "field-marked"],
    data: () => ({
        revealed: false,
        showPasswordGenerator: false,
        focussed: false
    }),
    computed: {
        marked: function (): boolean {
            return !!this.field.markedForRemoval;
        },
        renderType: function () {
            if (this.field.type === "password") {
                return this.revealed ? "text" : "password";
            }
            return this.field.type;
        },
        resettable: function () {
            return this.field.resetValue !== this.field.value;
        },
        label: function () {
            return Field.getDisplayName(this.field);
        },
        // Read-only: the step is shown, never edited here.
        stepNumber: function () {
            return fieldStepNumber(this.field);
        }
    },
    methods: {
        reset: function () {
            this.valueChanged(this.field.resetValue);
        },
        valueChanged: function (value) {
            this.$emit("field-value-changed", { uuid: this.field.uuid, value });
        },
        // Marks the field. The editor drops it only when the user saves.
        markClicked: function () {
            this.$emit("field-marked", { uuid: this.field.uuid, marked: true });
        },
        unmarkClicked: function () {
            this.$emit("field-marked", { uuid: this.field.uuid, marked: false });
        },
        passwordGeneratorClosed: function (payload) {
            if (payload?.value) this.valueChanged(payload.value);
            this.showPasswordGenerator = false;
        },
        onFocus() {
            this.focussed = true;
        },
        onBlur() {
            this.focussed = false;
        },
        copyToClipboard: async function (payload) {
            if (payload?.value) await copyStringToClipboard(payload.value);
        }
    }
};
</script>
