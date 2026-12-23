// Node test: every setting of every built-in plugin does something. A switch that nothing reads is worse than a
// missing one, because people think it works. And the other way round: a setting that is read has to be one that
// somebody can change.
//
// It reads the plugins' code: the JavaScript as the build bundles it, and the C++ files that name the plugin. A
// setting of Vencord's that Cinder doesn't have says so itself, unavailable: "Not on Cinder yet: ..." (js/cinder.js
// refreshHidden). Its page then shows it disabled, with that sentence.
// Not seen from here: a setting that is read but has no effect, or none on one system.
// Run: node runtime/test/deadsettings_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { BOOT_IMPORTS, NATIVE_HELPERS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";
import { pluginBuildOptions } from "../tools/plugin_syntax.mjs";

const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

// What is right as it is, and why.
const KNOWN = {
    "CustomIdle.remainInIdle": "its description says that it isn't on Cinder; #155 takes it out",
    "GreetStickerPicker.unholyMultiGreetEnabled": "as in Vencord, only for who writes it into the settings file",
    "GreetStickerPicker.multiGreetChoices": "goes with unholyMultiGreetEnabled",
    "IgnoreActivities.ignoredActivities": "Vencord's list, from an imported backup; Cinder's own is ignoredNames",
    "MessageLogger.showEdits": "Cinder's old name for inlineEdits, for who had switched it off",
};

const STRING = 0, BIGINT = 2, SELECT = 4, COMPONENT = 6, CUSTOM = 7;   // OptionType in js/cinder.js
// settings.store, settings.plain or settings.use(...), whatever the settings are called
const STORE = String.raw`(?<![\w$.])(?:this\.)?[\w$]+(?:\??\.(?:store|plain)\b|\.use\([^()]*\))`;

// How bundled code uses its settings: { reads, direct, writes, parts, dynamic }
//   direct    the keys it reads from the store itself: settings.store.a, ["a"], const { a } = settings.store
//   reads     those, and what it reads through a name for the store: const s = settings.store; s.a
//   writes    what it sets, also inside a list or object: settings.store.a = 1, settings.store.a[id] = 1, .push()
//   parts     texts in a computed key: settings.store[type + "Message"] -> "Message"
//   dynamic   the store goes somewhere else, or the key is only a variable
export function usage(code) {
    const reads = new Set(), direct = new Set(), writes = new Set(), parts = new Set();
    let dynamic = false;
    function from(store, into) {
        const each = (pattern, f) => { for (const m of code.matchAll(new RegExp(pattern, "g"))) f(...m.slice(1)); };
        each(String.raw`${store}\??(?:\.([\w$]+)|\.?\["([^"]+)"\])(\s*(?:[-+*/|&^%?]{1,2}=|\+\+|--|=(?![=>])))?`, (name, quoted, set) => {
            if (set) writes.add(name ?? quoted);
            if (set?.trim() !== "=") into.add(name ?? quoted);
        });
        each(String.raw`${store}\??\.([\w$]+)(?:\[[^\]]*\]\s*(?:\?\?)?=(?!=)|\.(?:push|splice|unshift|pop|shift|sort)\()`, name => writes.add(name));
        each(String.raw`delete ${store}\??\.([\w$]+)`, name => writes.add(name));
        each(String.raw`\{([^{}]*)\}\s*=\s*${store}(?![\w$.\[(?])`, names => {
            for (const n of names.split(",")) if (/^\s*\.\.\./.test(n)) dynamic = true; else into.add(/^\s*"?([\w$]*)/.exec(n)[1]);
        });
        each(String.raw`${store}(?:\?\.)?\[(?!"[^"]*"\])([^\]]*)`, key => {
            const texts = [...key.matchAll(/"([^"]+)"/g)].map(m => m[1]);
            if (texts.length) texts.forEach(t => parts.add(t)); else dynamic = true;
        });
        if (new RegExp(String.raw`(?:[(,:=]|\.\.\.|\breturn|\bin|=>)\s*${store}\s*[),;}]`).test(code)) dynamic = true;
    }
    from(STORE, direct);
    direct.forEach(k => reads.add(k));
    for (const [, name] of code.matchAll(new RegExp(String.raw`([\w$]+) = ${STORE}(?![\w$.\[(?])`, "g"))) from(String.raw`(?<![\w$.])${name.replaceAll("$", "\\$")}`, reads);
    return { reads, direct, writes, parts, dynamic };
}
// Whether something reads the option, in JavaScript or C++.
export function isRead(key, code, u, native) {
    if (u.reads.has(key) || native.includes(`"${key}"`)) return true;
    if ([...u.parts].some(t => key.includes(t))) return true;
    if (!u.dynamic) return false;
    // It may be read by a name that is only known at run time. Not when its name is nowhere but in its definition.
    const name = key.replaceAll("$", "\\$"), times = code.match(new RegExp(String.raw`(?<![\w$])${name}(?![\w$])`, "g"))?.length ?? 0;
    return times !== 1 || !new RegExp(String.raw`(?<![\w$])${name}"?: \{[^{}]*\btype: OptionType`).test(code);
}

// ---- the reading itself --------------------------------------------------------------------------------------------
{
    const read = (key, code, native = "") => isRead(key, code, usage(code), native);
    const DEF = `var settings = definePluginSettings({\n  a: {\n    type: OptionType.BOOLEAN\n  },\n  b: {\n    description: "text",\n    type: OptionType.STRING\n  }\n});\n`;
    check("nobody reads it", ["a", "b"].map(k => read(k, DEF)), [false, false]);
    for (const [what, code] of Object.entries({
        "settings.store.a": "if (settings.store.a) go();", "optional": "settings?.store?.a", "[\"a\"]": `go(settings.store["a"]);`, "another name": "pluginSettings2.store.a;", "plain": "go(settings.plain.a);",
        "this.settings": "this.settings.store.a", "taken apart": "const { b: x, a = 1 } = settings.store;", "use()": `const { a } = settings.use(["a"]);`,
        "through a name": "const s = settings.store;\ngo(s.a);", "as a default": "function f(s = settings.store) { return s.a; }", "+= reads too": "settings.store.a += 1;",
        "a key made at run time": `go(settings.store[x + "a"]);`, "handed on": `f(settings.store);\nfunction f(o) { return o["a"]; }`,
    })) check(`read: ${what}`, read("a", DEF + code), true);
    for (const [what, code] of Object.entries({
        "only set": "settings.store.a = true;", "something else called a": "go(message.a, other.store2.a);", "in a text": `go("settings.store.a is off");`.replace("settings.store.a", "settings a"),
        "handed on, but nobody names it": "f(settings.store);", "another key": `go(settings.store[x + "Message"]);`,
    })) check(`not read: ${what}`, read("a", DEF + code), false);
    check("read in C++", read("a", DEF, `cinder_setting_bool("X", "a", true)`), true);
    const w = code => [...usage(code).writes];
    check("set", ["settings.store.a = 1;", "settings.store.a[id] = 1;", "settings.store.a[id] ??= [];", "settings.store.a.push(1);", "delete settings.store.a[id];", "settings.store.a == 1;", "settings.store.a[0] == 1;"].map(w), [["a"], ["a"], ["a"], ["a"], ["a"], [], []]);
}

// ---- unavailable: "why" --------------------------------------------------------------------------------------------
const stored = new Map(), states = new Map(), logged = [];
const C = bootCinder({
    log: (level, text) => logged.push(String(text)),
    now: () => 1000, pluginEnabled: () => false, optionState: (plugin, state) => states.set(plugin, JSON.parse(state)),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: plugin => JSON.stringify(NATIVE_HELPERS[plugin] ?? []),
});
await bundle({ ts: `
    import { definePluginSettings } from "@api/Settings";
    import definePlugin, { OptionType } from "@utils/types";
    export default definePlugin({ name: "TestUnavailable", description: "", authors: [], settings: definePluginSettings({
        gone: { type: OptionType.BOOLEAN, description: "Shows a thing", default: true, unavailable: "Not on Cinder yet: no thing." },
        size: { type: OptionType.SELECT, description: "How big?", unavailable: "Not on Cinder.", options: [{ label: "S", value: 1, default: true }] },
        there: { type: OptionType.BOOLEAN, description: "Works", default: true },
        locked: { type: OptionType.BOOLEAN, description: "Locked", disabled: () => true },
    }) });
` }, { imports: BOOT_IMPORTS });
{
    const o = Object.fromEntries(JSON.parse(C.describe()).find(p => p.name === "TestUnavailable").options.map(o => [o.key, o]));
    check("its page says why, and that it can't be used, not that it is on", [o.gone.description, o.gone.default, o.gone.unavailable], ["Shows a thing. Not on Cinder yet: no thing.", false, true]);
    check("a select keeps its value", [o.size.description, o.size.default], ["How big? Not on Cinder.", 1]);
    check("another setting stays as it is, also one that a plugin disables", [o.there.description, o.there.default, o.there.unavailable, o.locked.unavailable], ["Works", true, undefined, undefined]);
    check("it is disabled, with the ones a plugin disables itself", states.get("TestUnavailable"), { hidden: [], disabled: ["gone", "size", "locked"] });
}

// ---- the plugins there are -----------------------------------------------------------------------------------------
const folders = fs.readdirSync(path.join(R, "plugins")).sort();
const entries = folders.map(d => ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => `plugins/${d}/${f}`).find(f => fs.existsSync(path.join(R, f)))).filter(Boolean);
const cpp = ["core", "ui", "platform", "plugins"].flatMap(d => fs.readdirSync(path.join(R, d), { recursive: true }).map(f => path.join(R, d, f))).filter(f => /\.(cpp|h|mm)$/.test(f))
    .map(f => fs.readFileSync(f, "utf8").replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm, ""));
const problems = [], known = new Set();
const report = (id, text) => { if (id in KNOWN) known.add(id); else problems.push(`${id}: ${text}`); };
let count = 0;
const settings = new Set();
const before = C.plugins.length;
await bundle(entries);
check("each defines one plugin", C.plugins.length - before, entries.length);
// An option whose own default is of another type: once that is saved, the store would call it unreadable.
{
    let read = 0;
    for (const p of C.plugins.slice(before)) for (const o of JSON.parse(C.describe()).find(d => d.name === p.name).options) {
        if (o.default === null || o.unavailable) continue;
        stored.set(`${p.name}.${o.key}`, JSON.stringify(o.default));
        void p.settings.store[o.key];
        read++;
    }
    check("every default is of its option's type", logged.filter(l => l.includes("can't be read")), []);
    ok("... of many", read > 200, read);
    stored.clear();
}
for (const [i, entry] of entries.entries()) {
    const p = C.plugins[before + i], def = p.settings?.def ?? {};
    const { outputFiles: [{ text: code }] } = await build({ ...pluginBuildOptions(R, path.join(R, entry), path.join(R, "out/unused.js")), write: false });
    const native = cpp.filter(t => t.includes(`"${p.name}"`)).join("\n"), u = usage(code);
    const setNatively = k => new RegExp(String.raw`cinder_setting_set\w*\([^;]*"${k}"`).test(native);
    for (const [key, d] of Object.entries(def)) {
        count++;
        const id = `${p.name}.${key}`, read = isRead(key, code, u, native);
        settings.add(id);
        if (d.unavailable !== undefined) {
            if (read) report(id, "says that it is unavailable, but something reads it");
            if (!/^Not on Cinder\b.*\.$/.test(d.unavailable)) report(id, `unavailable needs a sentence: "Not on Cinder yet: ..."`);
        } else if (!read && !d.onChange && d.type !== COMPONENT) report(id, "nothing reads it");
        else if ((d.hidden === true || d.type === BIGINT || d.type === CUSTOM) && !u.writes.has(key) && !setNatively(key) && !u.dynamic) report(id, "nobody can change it: it has no place on the plugin's page, and no code sets it");
    }
    const none = key => !(key in def) && !u.writes.has(key) && !setNatively(key);
    for (const key of u.direct) if (none(key)) report(`${p.name}.${key}`, "is read, but there is no such setting");
    for (const [, key] of native.matchAll(new RegExp(String.raw`cinder_setting(?:_bool|_raw)?\("${p.name}", "(\w+)"`, "g"))) if (key !== "enabled" && none(key)) report(`${p.name}.${key}`, "is read in C++, but there is no such setting");
}
check("settings that do nothing, or that nobody can change", problems, []);
// One that is right by now has to go. (One whose setting is gone may stay for a while: a pull request takes it out.)
check("KNOWN has only what needs it", Object.keys(KNOWN).filter(id => settings.has(id) && !known.has(id)), []);
ok(`${count} settings of ${entries.length} plugins`, entries.length > 100 && count > 200);
done();
