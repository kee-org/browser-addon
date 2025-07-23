<template>
    <v-dialog
:model-value="true" fullscreen persistent :scrim="false" :transition="dialogTransition"
        @keydown.esc="cancel">
        <v-card>
            <div>
                <v-card-text>
                    <v-select
v-model="selectedProfile" :items="items" :label="$i18n('password_profile')"
                        color="secondary" :hint="$i18n('password_profile_hint')" persistent-hint class="mt-0"
                        @update:model-value="profileChanged" />
                    <div v-if="siteRules" class="d-flex flex-wrap ga-1 mb-2">
                        <v-chip v-for="chip in siteRuleChips" :key="chip" size="small" variant="tonal">
                            {{ chip }}
                        </v-chip>
                    </div>
                    <v-card
:loading="loading" class="mx-auto px-3 py-0 mt-4" style="font-family: monospace"
                        max-width="300">
                        <v-container class="justify-space-between" style="display: flex; column-gap: 1rem;">
                            <v-sheet class="flex-grow-1" style="align-self: center; flex-shrink: 1; overflow-wrap: anywhere; text-align: center;">
                                {{ renderedPassword }}
                            </v-sheet>
                            <v-sheet style="align-self: center;">
                                <v-btn size="small" icon @click="revealed = !revealed">
                                    <mdi-eye v-if="revealed" scale="150" />
                                    <mdi-eye-off v-if="!revealed" scale="150" />
                                </v-btn>
                            </v-sheet>
                    </v-container>
                    </v-card>
                    <div v-if="!standalone">
                        <br />
                        {{ $i18n("password_will_be_set_on_field") }}
                    </div>
                    <div v-if="showCopyOption">
                        <v-checkbox v-model="forceCopy" :label="$i18n('also_copy_to_clipboard')">
                        </v-checkbox>
                    </div>
                    <div v-if="!standalone">
                        {{ forceCopyHint }}
                    </div>
                    <div v-if="insertError" class="text-error mt-2" role="alert">
                        {{ insertError }}
                    </div>
                </v-card-text>
            </div>
            <v-card-actions>
                <v-list-item class="w-100">
                    <div class="justify-self-end d-flex ga-2">
                        <v-btn variant="elevated" color="tertiary" @click="cancel">
                            {{ cancelButtonText }}
                        </v-btn>

                        <v-btn variant="elevated" color="primary" :disabled="disabled" @click="ok">
                            {{ okButtonText }}
                        </v-btn>
                    </div>
                </v-list-item>
            </v-card-actions>
        </v-card>
        <MdiMenuUp v-if="false" />
        <MdiMenuDown v-if="false" />
    </v-dialog>
</template>

<script lang="ts">
import { Port } from "../../common/port";
import { Action } from "../../common/Action";
import { SaveState } from "../../common/SaveState";
import { SITE_RULES_PROFILE } from "../../common/passwordRulesProfile";
import type { InsertResult } from "../insertResult";
import useStore from "../../store";
import { mapState } from "pinia";

export default {
    // passwordRules: the passwordrules attribute of the page field the generator was opened for.
    // canInsert (with standalone): that field can take the password. The primary button then inserts
    // it, and the "Also copy" option is offered, checked each time the generator opens.
    props: ["field", "standalone", "topmost", "passwordRules", "canInsert"],
    emits: ["copy-to-clipboard", "dialog-closed"],
    setup() {
        const { updateGeneratedPassword } = useStore();
        return { updateGeneratedPassword };
    },
    data() {
        return {
            selectedProfile: "",
            // Not remembered between openings: the option starts checked every time Insert is offered.
            forceCopy: this.standalone && this.canInsert === true,
            revealed: false,
            loading: false,
            cachedGeneratedPassword: "",
            insertError: "",
            // Once the user picks a profile, neither the site's rules nor the default replace it.
            profileChosenByUser: false
        };
    },
    watch: {
        // The site-rules entry is preselected when it appears, even if the default profile was
        // selected while the rules were still unknown. The normal default profile is selected
        // when it is withdrawn (the background then generates with that profile).
        siteRules: {
            immediate: true,
            handler: function (rules) {
                if (rules && !this.profileChosenByUser && this.selectedProfile !== SITE_RULES_PROFILE) {
                    this.selectedProfile = SITE_RULES_PROFILE;
                    this.generateWith(SITE_RULES_PROFILE);
                } else if (!rules && this.selectedProfile === SITE_RULES_PROFILE) {
                    this.selectedProfile = this.PasswordProfiles[0]?.name ?? "";
                }
            }
        },
        // The default profile is used until something better is known, so that a password is ready
        // as soon as the generator opens.
        PasswordProfiles: {
            immediate: true,
            handler: function (profiles) {
                if (this.selectedProfile === "" && profiles?.length > 0) {
                    this.selectedProfile = profiles[0].name;
                    this.generateWith(this.selectedProfile);
                }
            }
        },
        // The newest password the server sent is the one shown. It is cleared from the shared state
        // as soon as it has been taken, so that it does not stay in the extension's state.
        generatedPassword: function (newValue) {
            if (!newValue) return;
            this.cachedGeneratedPassword = newValue;
            this.loading = false;
            this.updateGeneratedPassword("");
        }
    },
    computed: {
        ...mapState(useStore, ["PasswordProfiles", "saveState", "generatedPassword", "siteRules"]),
        items: function () {
            const profiles = this.PasswordProfiles.map(p => ({ title: p.name, value: p.name }));
            if (!this.siteRules) return profiles;
            const siteEntry = {
                title: this.$i18n("password_profile_suitable_for", [this.siteRules.host]),
                value: SITE_RULES_PROFILE
            };
            return [siteEntry, ...profiles];
        },
        siteRuleChips: function () {
            const s = this.siteRules?.summary;
            if (!s) return [];
            const chips: string[] = [];
            if (s.minLength !== undefined && s.maxLength !== undefined) {
                chips.push(this.$i18n("password_rules_length_between", [String(s.minLength), String(s.maxLength)]));
            } else if (s.minLength !== undefined) {
                chips.push(this.$i18n("password_rules_length_at_least", [String(s.minLength)]));
            } else if (s.maxLength !== undefined) {
                chips.push(this.$i18n("password_rules_length_at_most", [String(s.maxLength)]));
            }
            if (s.required.length > 0) {
                chips.push(this.$i18n("password_rules_required", [s.required.join(", ")]));
            }
            if (s.symbols) chips.push(this.$i18n("password_rules_symbols", [s.symbols]));
            if (s.maxConsecutive > 0) {
                chips.push(this.$i18n("password_rules_max_repeats", [String(s.maxConsecutive)]));
            }
            return chips;
        },
        insertMode: function () {
            return this.standalone && this.canInsert === true;
        },
        // The checkbox is offered when the password is applied to a field, which may also be copied.
        showCopyOption: function () {
            return !this.standalone || this.insertMode;
        },
        disabled: function () {
            return !this.cachedGeneratedPassword;
        },
        forceCopyHint: function () {
            return this.forceCopy ? this.$i18n("generatePassword_done_2") : "";
        },
        renderedPassword: function () {
            return this.revealed
                ? this.cachedGeneratedPassword
                : "*".repeat(this.cachedGeneratedPassword.length);
        },
        okButtonText: function () {
            if (this.insertMode) {
                return this.forceCopy
                    ? this.$i18n("generator_action_insert_and_copy")
                    : this.$i18n("generator_action_insert");
            } else if (this.standalone) {
                return this.$i18n("generator_action_copy");
            } else if (this.forceCopy) {
                return this.$i18n("generator_action_apply_and_copy");
            } else {
                return this.$i18n("generator_action_apply");
            }
        },
        cancelButtonText: function () {
            return this.standalone ? this.$i18n("close") : this.$i18n("cancel");
        },
        dialogTransition: function () {
            return this.topmost ? "false" : "dialog-transition";
        }
    },
    methods: {
        ok: async function () {
            if (this.insertMode) {
                this.insert();
                return;
            }
            if (this.cachedGeneratedPassword) this.reportPasswordUsed();
            if (this.standalone || this.forceCopy) {
                this.$emit("copy-to-clipboard", { value: this.cachedGeneratedPassword });
            }
            this.$emit("dialog-closed", { value: this.cachedGeneratedPassword });
        },
        // Tells the background the password is used, so that its backup is stored. Opening the
        // generator, changing the profile and cancelling never do this.
        reportPasswordUsed: function () {
            Port.postMessage({
                action: Action.BackupGeneratedPassword,
                generatedPassword: this.cachedGeneratedPassword
            });
        },
        cancel: function () {
            this.$emit("dialog-closed");
        },
        // Sends the password to the background, which puts it into the recorded field. It is kept
        // nowhere else; the answer arrives through insertFinished. The copy, if asked for, is made
        // now so that a failed insert does not lose the password.
        insert: function () {
            this.insertError = "";
            if (this.forceCopy) {
                this.$emit("copy-to-clipboard", { value: this.cachedGeneratedPassword });
                // The copy is made even if the insert fails, so the password counts as used now.
                this.reportPasswordUsed();
            }
            Port.postMessage({
                action: Action.InsertGeneratedPassword,
                generatedPassword: this.cachedGeneratedPassword
            });
        },
        insertFinished: function (result: InsertResult) {
            if (result === "filled") {
                this.$emit("dialog-closed", { value: this.cachedGeneratedPassword });
            } else {
                this.insertError = this.$i18n("generator_insert_failed");
            }
        },
        profileChanged: function (item: string) {
            this.profileChosenByUser = true;
            this.generateWith(item);
        },
        generateWith: function (profile: string) {
            this.loading = true;
            Port.postMessage({
                action: Action.GeneratePassword,
                passwordProfile: profile,
                url: (this.saveState as SaveState)?.newEntry?.URLs?.[0],
                passwordRules: this.passwordRules
            });
        }
    }
};
</script>
<style>
.v-input--checkbox .v-messages__wrapper {
    min-height: 32px;
}

.v-text-field__details .v-messages__message,
.v-input--checkbox .v-messages__message {
    line-height: 16px;
}
</style>
