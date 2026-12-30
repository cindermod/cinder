// Node test: ShikiCodeblocks' preview on its settings page: an example in the colours of the theme in use.
// Run: node runtime/test/shiki_preview_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), slots = new Map();
let clock = 1000, on = true, broken = false;
const C = bootCinder({
    now: () => clock, pluginEnabled: () => on,
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    nativeHelpers: p => p === "ShikiCodeblocks" ? '["setPalette"]' : "[]", nativeCall: () => "true", themePluginColors: () => 1,
    uiSet: (slot, json) => { slots.set(slot, json); },
}, { allowErrors: /could not load the theme/ });
globalThis.fetch = async url => {
    if (broken) throw new Error("no network");
    const light = url.includes("light");
    return { text: async () => JSON.stringify({
        colors: { "editor.background": light ? "#ffffff" : "#101010", "editor.foreground": light ? "#000000" : "#d4d4d4" },
        tokenColors: [{ scope: "keyword", settings: { foreground: light ? "#0000ff" : "#569cd6" } }, { scope: "comment", settings: { foreground: "#6a9955" } }],
    }) };
};
const { default: Plugin, themes } = await bundle("plugins/shikiCodeblocks/index.ts", { imports: BOOT_IMPORTS });
C.sync();
const S = Plugin.settings.store;
const settle = async () => { for (let i = 0; i < 50; i++) { clock += 50; C.tick(); await new Promise(setImmediate); } };
const page = () => JSON.parse(slots.get("setting:ShikiCodeblocks:preview") || "null");
const all = (n, out = []) => { if (n) { out.push(n); (n.c ?? []).forEach(c => all(c, out)); } return out; };
const text = () => all(page()).map(n => n.s ?? "").join("").replace(/\u00a0/g, " ");
const hex = v => v == null ? v : (v >>> 0).toString(16).padStart(8, "0");
// The colour of a word, however its text is grouped.
const colorOf = word => { const n = all(page()).find(n => n.s?.replace(/\u00a0/g, " ").trim() === word); return hex(n?.st?.color ?? n?.color ?? n?.st?.fg ?? n?.col); };
const backs = () => all(page()).map(n => n.st?.bg).filter(Boolean).map(hex);

C.settingsExpanded("ShikiCodeblocks", true);
await settle();
check("the example is there", ["function greet(name: string) {", "    const times = 3;"].map(t => text().includes(t)), [true, true]);
check("in the theme's colours", [colorOf("function"), colorOf("// Says hello a few times")], ["569cd6ff", "6a9955ff"]);
check("on its background", backs(), ["101010ff"]);
S.theme = themes.LightPlus;
await settle();
check("another theme", [colorOf("function"), backs()], ["0000ffff", ["ffffffff"]]);
S.bgOpacity = 50;
await settle();
check("and its opacity", backs(), ["ffffff80"]);
S.tryDiscordHighlighter = 3;
await settle();
check("Discord's highlighter", text(), "Code keeps Discord's colors.");
S.tryDiscordHighlighter = 1; broken = true; S.theme = themes.Nord;
await settle();
check("a theme that can't be loaded", text(), "The theme could not be loaded.");
on = false; C.syncOne("ShikiCodeblocks");
await settle();
check("the plugin is off", text(), "Turn the plugin on to see a preview of the theme.");
done();
