// Static checks only. None of the example plugins below should run.
import "./keep_in_folder.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diagnose } from "../tools/check-plugin/diagnostics.mjs";

const codes = source => diagnose(source).map(w => w.code);
const plugin = body => `export default definePlugin({ name: "Example", ${body} });`;
assert.deepEqual(diagnose(readFileSync(new URL("../../docs/portable-plugin/index.ts", import.meta.url), "utf8")), []);
assert.deepEqual(codes(plugin('patches: [{ find: "menu", replacement: { match: /a[,}]/, replace: "$self.run()" } }]')), ["webpack-patch"]);
assert.deepEqual(codes('import { findByCodeLazy as lookup } from "@webpack"; const module = lookup("prefix");'), ["webpack-patch"]);
assert.deepEqual(codes('import * as W from "@webpack"; W.findByCode("hello");'), ["webpack-patch"]);
assert.deepEqual(codes(String.raw`
    import type { findByCode } from "@webpack";
    import { findStore, findByProps } from "@webpack";
    type Example = { patches: [{ find: string }], start(): void };
    // definePlugin({ patches: [{}] })
    const hint = "findByCode()";
    const pattern = /definePlugin\(\{patches:\[1\]\}\)/;
    findStore("GuildStore"); findByProps("getGuild");
    export default definePlugin({ patches: [], start(){ return "abc".replace(/a/, "b"); } });
`), []);

const settings = `
    import { definePluginSettings } from "@api/Settings";
    const prefs = definePluginSettings({
        first: { type: OptionType.STRING, default: "second" },
        second: { type: OptionType.BOOLEAN },
        third: { type: OptionType.BOOLEAN, onChange(value) { apply(value); } },
        preview: { type: OptionType.COMPONENT, component: () => <Preview/> },
    });
`;
const unused = diagnose(settings + plugin(`
    settings: prefs, start() {
        /* prefs.store.second */
        type Hint = typeof prefs.store.second;
        return \`prefs.store.second \${prefs.store.first}\`;
    }
`));
assert.deepEqual(unused.map(w => w.code), ["unused-setting"]);
assert.match(unused[0].message, /second/);
for (const read of [
    'return [prefs.store["first"], prefs.use(["second"]).second]',
    'const { first, second } = prefs.store',
    'return prefs.store[name]',
    'return [prefs?.store.first, prefs.store?.second]',
    'return build(prefs.plain)',
]) assert.deepEqual(codes(settings + plugin(`settings: prefs, start() { ${read}; }`)), []);
assert.deepEqual(codes(plugin("options: { forgotten: { type: OptionType.STRING } }")), ["unused-setting"]);

const picker = 'import { openFile as choose } from "@api/Upload";';
const missing = diagnose(picker + plugin('requires: ["fetch"], async start() { const selected = await choose(); }'));
assert.deepEqual(missing.map(w => w.code), ["missing-requires"]);
assert.match(missing[0].message, /files\.pick/);
assert.deepEqual(codes(plugin('start: () => globalThis.__native.openFile()')), ["missing-requires"]);
assert.deepEqual(codes(plugin('start() { __native.copy("x"); __native.copy("y"); }')), ["missing-requires"]);
assert.deepEqual(codes('import { addMessagePreSendListener } from "@api/MessageEvents";' + plugin('start() { addMessagePreSendListener(f); }')), ["missing-requires"]);
for (const body of [
    'requires: ["files.pick"], start() { choose(); }',
    'requires: needed, start() { choose(); }',
    'start() { if (hostHas("files.pick")) choose(); }',
    'start() { if (hostState("files.pick") !== "yes") return; choose(); }',
    'start() { hostHas("files.pick") && choose(); }',
    'start() { choose?.(); }',
    'start() { setTimeout(() => choose(), 1); }',
    'start() { try { choose(); } catch { fallback(); } }',
    'onBeforeMessageSend() {}, contextMenus: { message() { choose(); } }',
    'start() { const message = "__native.openFile()"; /* choose() */ }',
]) assert.deepEqual(codes(picker + plugin(body)), [], body);
assert.deepEqual(codes("function openFile() {}" + plugin('start() { openFile(); }')), []);
console.log("Plugin diagnostics passed");
