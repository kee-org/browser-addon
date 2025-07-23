import js from "@eslint/js";
import tseslint from "typescript-eslint";
import pluginVue from "eslint-plugin-vue";
import vueParser from "vue-eslint-parser";
import vuetify from "eslint-plugin-vuetify";
import stylistic from "@stylistic/eslint-plugin";
import prettierRecommended from "eslint-plugin-prettier/recommended";
import globals from "globals";

// Inline (non-void) HTML elements, as previously imported from
// eslint-plugin-vue/lib/utils/inline-non-void-elements.json (no longer a public path)
const INLINE_ELEMENTS = [
    "a", "abbr", "audio", "b", "bdi", "bdo", "canvas", "cite", "code", "data", "del", "dfn",
    "em", "i", "iframe", "ins", "kbd", "label", "map", "mark", "noscript", "object", "output",
    "picture", "q", "ruby", "s", "samp", "small", "span", "strong", "sub", "sup", "svg", "time",
    "u", "var", "video"
];
const htmlElementContentNewlineIgnores = ["v-btn", "pre", "textarea", "v-icon", ...INLINE_ELEMENTS];

export default tseslint.config(
    {
        ignores: [
            "**/*.d.ts",
            "**/*.js",
            "**/*.cjs",
            // The previous ESLint 8 setup never linted .vue files in practice. Remove this to
            // start linting them (they currently report a number of template formatting issues).
            "**/*.vue",
            "dist/**",
            "extension/**",
            "public/**",
            "src/lib/**",
            ".testing-web-ext-*/**"
        ]
    },
    {
        // ESLint 8 did not report unused eslint-disable directives by default
        linterOptions: {
            reportUnusedDisableDirectives: "off"
        }
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    ...pluginVue.configs["flat/recommended"],
    prettierRecommended,
    ...vuetify.configs["flat/base"],
    {
        files: ["**/*.ts", "**/*.vue"],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.webextensions,
                browser: "readonly",
                chrome: "readonly"
            },
            parser: vueParser,
            parserOptions: {
                parser: tseslint.parser,
                project: "tsconfig.json",
                tsconfigRootDir: import.meta.dirname,
                sourceType: "module",
                extraFileExtensions: [".vue"]
            }
        },
        plugins: {
            "@stylistic": stylistic
        },
        rules: {
            "prettier/prettier": "off",
            "vue/html-indent": "off",
            "vue/max-attributes-per-line": "off",
            "vue/html-closing-bracket-newline": "off",
            "vue/html-self-closing": "off",
            "vue/require-prop-types": "off",
            "vue/singleline-html-element-content-newline": ["error", {
                "ignoreWhenNoAttributes": true,
                "ignoreWhenEmpty": true,
                "ignores": htmlElementContentNewlineIgnores
            }],
            "vue/multiline-html-element-content-newline": ["error", {
                "ignoreWhenEmpty": true,
                "ignores": htmlElementContentNewlineIgnores,
                "allowEmptyLines": false
            }],
            "vue/attribute-hyphenation": "off",
            "vue/multi-word-component-names": "off",
            "@typescript-eslint/consistent-type-assertions": "error",
            "@stylistic/member-delimiter-style": [
                "error",
                {
                    "multiline": {
                        "delimiter": "semi",
                        "requireLast": true
                    },
                    "singleline": {
                        "delimiter": "semi",
                        "requireLast": false
                    }
                }
            ],
            "@stylistic/quotes": [
                "error",
                "double",
                {
                    "avoidEscape": true
                }
            ],
            "@stylistic/semi": [
                "error",
                "always"
            ],
            "arrow-body-style": "error",
            "@stylistic/arrow-parens": [
                "error",
                "as-needed"
            ],
            "camelcase": "error",
            "@stylistic/comma-dangle": "error",
            "@stylistic/eol-last": "error",
            "id-denylist": [
                "error",
                "any",
                "Number",
                "number",
                "String",
                "string",
                "Boolean",
                "boolean"
            ],
            "id-match": "error",
            "@stylistic/max-len": [
                "error",
                {
                    "code": 250
                }
            ],
            "@stylistic/new-parens": "error",
            "no-duplicate-case": "error",
            "no-eval": "error",
            "@stylistic/no-multiple-empty-lines": [
                "error",
                {
                    "max": 2
                }
            ],
            "no-redeclare": "error",
            "no-sequences": "off",
            "no-shadow": "off",
            "@typescript-eslint/no-shadow": "error",
            "no-throw-literal": "error",
            "@stylistic/no-trailing-spaces": [
                "error",
                {
                    "ignoreComments": true
                }
            ],
            "no-undef-init": "error",
            "no-underscore-dangle": "off",
            "no-unsafe-finally": "error",
            "no-unused-expressions": "off",
            "@typescript-eslint/no-unused-expressions": [
                "error",
                {
                    "allowShortCircuit": true
                }
            ],
            "no-var": "error",
            "one-var": [
                "error",
                "never"
            ],
            "prefer-const": "error",
            "curly": [2, "multi-line"],
            "@typescript-eslint/explicit-module-boundary-types": "off",
            "@typescript-eslint/no-explicit-any": "off",
            "@typescript-eslint/no-unused-vars": "off"
        }
    }
);
