// Node test: ShikiCodeblocks. The theme's colours go to native.cpp (setPalette) and its
// editor.background, at bgOpacity, to Phoenix's background-code token in the dark and light themes,
// as Vencord paints its block. Light themes are in the list again. An opacity change only resets
// the background; "Always" Discord's highlighter and stop put Phoenix's back; the background waits
// for Cinder's themes.
// Run: node runtime/test/shikicodeblocks_test.mjs (needs npm install in runtime/tools).
import "./keep_in_folder.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "./quickjs_env.mjs";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-shiki-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin, themes, background } from ${JSON.stringify(path.join(R, "plugins/shikiCodeblocks/index.ts"))};\nexport { Settings } from "@api/Settings";\n`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({
    entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, jsx: "transform", jsxFactory: "__cinder.h",
    jsxFragment: "__cinder.Fragment", alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error",
});

const stored = new Map(), palettes = [], bgs = [];
let themesReady = true, now = 1000;
globalThis.__native = new Proxy({
    now: () => now, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: p => p === "ShikiCodeblocks" ? '["setPalette"]' : "[]",
    nativeCall: (p, name, args) => { palettes.push(JSON.parse(args)[0]); return "true"; },
    themePluginColors: (plugin, json) => { if (!themesReady) return -1; bgs.push([plugin, JSON.parse(json)]); return 1; },
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const fetched = [];
globalThis.fetch = async url => {
    fetched.push(url);
    const light = url.includes("light");
    return { ok: true, text: async () => JSON.stringify({
        colors: { "editor.background": light ? "#ffffff" : "#1e1e1e", "editor.foreground": light ? "#000000" : "#d4d4d4" },
        tokenColors: [{ scope: "keyword", settings: { foreground: light ? "#0000ff" : "#569cd6" } }],
    }) };
};
const { Plugin, themes, background, Settings } = await import(pathToFileURL(bundle).href);
const settings = Settings.plugins.ShikiCodeblocks;

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const hex = v => v == null ? null : "#" + (v >>> 0).toString(16).padStart(8, "0");
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
const tick = async () => { now += 1100; C.tick?.(); await flush(); };
const lastBg = () => { const j = bgs.at(-1)?.[1]; return j && j.dark ? [hex(j.dark["background-code"]), hex(j.light["background-code"])] : j; };

check("Vencord's light themes are listed", ["LightPlus", "GithubLight", "CatppuccinLatte", "SolarizedLight"].every(k => k in themes), true);
check("61 themes, as Vencord's", Object.keys(themes).length, 61);
check("background: opaque at 100", hex(background({ colors: { "editor.background": "#1e1e1e" } }, 100)), "#1e1e1eff");
check("background: bgOpacity as alpha", hex(background({ colors: { "editor.background": "#1e1e1e" } }, 40)), "#1e1e1e66");
check("background: short and alpha hex", [hex(background({ colors: { "editor.background": "#fff" } }, 100)), hex(background({ colors: { "editor.background": "#00000080" } }, 50))], ["#ffffffff", "#00000040"]);
check("background: none in the theme", background({ colors: {} }, 100), null);

Plugin.start();
await flush();
check("start: palette sent", palettes.at(-1)?.[1], "#569cd6");
check("start: the theme's background in dark and light", lastBg(), ["#1e1e1eff", "#1e1e1eff"]);

settings.theme = themes.LightPlus;
await tick();
check("a light theme: its palette", palettes.at(-1)?.[1], "#0000ff");
check("and its white background", lastBg(), ["#ffffffff", "#ffffffff"]);

const fetches = fetched.length, pals = palettes.length;
settings.bgOpacity = 50;
await tick();
check("opacity: background only, nothing fetched or repainted", [lastBg(), fetched.length - fetches, palettes.length - pals], [["#ffffff80", "#ffffff80"], 0, 0]);

settings.tryDiscordHighlighter = 3;   // Always
await tick();
check("Always Discord's: palette and background back to Phoenix's", [palettes.at(-1), bgs.at(-1)[1]], [null, {}]);
settings.tryDiscordHighlighter = 1;
await tick();
check("back to Shiki: both again", [palettes.at(-1)?.[1], lastBg()], ["#0000ff", ["#ffffff80", "#ffffff80"]]);

Plugin.stop();
check("stop: both cleared", [palettes.at(-1), bgs.at(-1)[1]], [null, {}]);

// Cinder's themes not ready: the palette goes, the background follows once they are.
themesReady = false;
const before = bgs.length;
Plugin.start();
await flush();
check("themes not ready: palette sent, no background yet", [palettes.at(-1)?.[1], bgs.length - before], ["#0000ff", 0]);
themesReady = true;
await tick();
check("then the background", lastBg(), ["#ffffff80", "#ffffff80"]);
Plugin.stop();

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
