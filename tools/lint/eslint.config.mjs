// Only what is nearly always a mistake (tools/lint.py). No style rules: the code keeps its own layout.
import js from "@eslint/js";
import globals from "globals";
import ts from "typescript-eslint";

const NOT_MISTAKES = ["no-empty", "no-regex-spaces", "no-control-regex", "no-useless-escape", "no-case-declarations"];
const rules = Object.fromEntries(Object.keys(js.configs.recommended.rules).filter(r => !NOT_MISTAKES.includes(r)).map(r => [r, "error"]));
rules["no-unused-vars"] = ["error", { args: "none", caughtErrors: "none" }];
// What js/cinder.js, or an engine without a browser, really has.
const names = "__native __cinder __cinderEncodeForm VencordNative window console URL URLSearchParams Headers Response TextEncoder TextDecoder FormData Blob File " +
    "fetch open atob btoa setTimeout setInterval clearTimeout clearInterval queueMicrotask";
const cinder = Object.fromEntries(names.split(" ").map(n => [n, "readonly"]));

export default [
    { ignores: ["**/node_modules/**", "**/third_party/**", "**/out/**", "**/.next/**", "website/public/**"] },
    { linterOptions: { reportUnusedDisableDirectives: false } },
    { files: ["**/*.{js,mjs,cjs}"], languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: globals.node }, rules },
    { files: ["runtime/js/**/*.js"], languageOptions: { globals: { ...Object.fromEntries(Object.keys(globals.node).map(n => [n, "off"])), ...globals.es2025, ...cinder } } },
    { files: ["runtime/test/*.mjs"], languageOptions: { globals: { __cinder: "readonly", __native: "writable" } } },
    { files: ["website/**/*.{jsx,mjs}"], languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } }, globals: { ...globals.browser, ...globals.node } } },
    // The type check (tsc) knows undefined and unused names in these better.
    { files: ["**/*.{ts,tsx}"], languageOptions: { parser: ts.parser, parserOptions: { ecmaFeatures: { jsx: true } } }, rules: { ...rules, "no-undef": "off", "no-unused-vars": "off", "no-redeclare": "off" } },
];
