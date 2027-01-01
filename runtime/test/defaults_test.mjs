// Node test: no plugin that comes with Cinder is on until somebody turns it on. Only the required ones run without
// that: they are part of Cinder and have no switch.
// The C++ side has a default of its own wherever it reads a plugin's switch, so that one is checked too: with the wrong
// one there, a plugin's native half works while its page says that it is off.
// Run: node runtime/test/defaults_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { NATIVE_HELPERS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const REQUIRED = ["NoTrack", "Settings", "Updater"];

const saved = new Map();
const C = bootCinder({
    now: () => 1000, pluginEnabled: (name, byDefault) => saved.get(name) ?? byDefault,
    nativeHelpers: plugin => JSON.stringify(NATIVE_HELPERS[plugin] ?? []),
});
const before = C.plugins.length;
const entries = fs.readdirSync(path.join(R, "plugins")).sort()
    .map(d => ["index.tsx", "index.ts", "index.jsx", "index.js"].map(f => `plugins/${d}/${f}`).find(f => fs.existsSync(path.join(R, f)))).filter(Boolean);
await bundle(entries);
const plugins = C.plugins.slice(before);
check("each file defines one plugin", plugins.length, entries.length);
ok(`${plugins.length} plugins`, plugins.length > 100);

check("only Cinder's own are required", plugins.filter(p => p.required).map(p => p.name).sort(), REQUIRED);
check("none is on by default", plugins.filter(p => p.enabledByDefault).map(p => p.name), []);
check("nobody chose: only the required ones run", plugins.filter(p => C.isEnabled(p)).map(p => p.name).sort(), REQUIRED);
check("the page of the plugins says the same", JSON.parse(C.describe()).filter(p => p.enabledByDefault).map(p => p.name).sort(), REQUIRED);

// The message menu asks the C++ side whether a plugin is on, and that goes by the default describe() gives: with
// another one there than JavaScript's, a plugin that runs would have no entries.
{
    const said = new Map(JSON.parse(C.describe()).map(p => [p.name, p.enabledByDefault]));
    const menus = plugins.filter(p => p.contextMenus?.message);
    check("message menus: on for C++ exactly when it is on for JavaScript", menus.filter(p => said.get(p.name) !== !!C.isEnabled(p)).map(p => p.name), []);
    ok(`... of ${menus.length} plugins`, menus.length > 15);
}

// A choice that was saved stays, both ways.
const logger = plugins.find(p => p.name === "MessageLogger");
saved.set("MessageLogger", true);
check("turned on stays on", C.isEnabled(logger), true);
saved.set("MessageLogger", false);
check("turned off stays off", C.isEnabled(logger), false);

const sources = ["core", "ui", "platform", "plugins"].flatMap(d => fs.readdirSync(path.join(R, d), { recursive: true }).map(f => path.join(d, f)))
    .filter(f => /\.(cpp|h|mm)$/.test(f)).map(f => [f.replaceAll("\\", "/"), fs.readFileSync(path.join(R, f), "utf8").replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/.*$/gm, "")]);
const on = [];
let reads = 0;
for (const [file, text] of sources)
    for (const [, name, byDefault] of text.matchAll(/cinder_(?:plugin_enabled\(|setting_bool\((?=[^;]*?"enabled"))((?:[^(),;]|\(\))+)(?:,\s*"enabled"\s*)?,\s*(true|false)\s*\)/g)) {
        reads++;
        if (byDefault === "true") on.push(`${file}: ${name.trim()}`);
    }
ok(`${reads} places in C++ read a plugin's switch`, reads > 20);
check("none of them takes a plugin for on that nobody turned on", on, []);
const def = sources.find(([f]) => f === "core/plugins.h")[1];
ok("a plugin that says nothing about it is off", /bool enabledByDefault = false;/.test(def));
check("nothing in C++ turns one on by default", sources.filter(([, t]) => /enabledByDefault\s*=\s*true/.test(t)).map(([f]) => f), []);

// The themes that come with Cinder are off the same way: what is on is only what the settings name, and only the Themes page writes that.
check("what turns a theme on", sources.filter(([, t]) => /(?:setting_set\w*\("Cinder", |set_in_list\()"enabledThemes"/.test(t)).map(([f]) => f), ["ui/themes.cpp"]);
const looked = fs.readFileSync(path.join(R, "test/ready_themes_test.mjs"), "utf8");
check("each of them is checked by ready_themes_test.mjs", fs.readdirSync(path.join(R, "themes")).filter(f => !looked.includes(`"${f.replace(/\.json$/, "")}"`)), []);
done();
