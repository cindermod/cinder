// Node test: ShikiCodeblocks' preview on its settings page: an example in the colours of the theme in use.
// Run: node runtime/test/shiki_preview_test.mjs
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map(), slots = new Map();
const palettes = [], backgrounds = [], requests = [], answers = [];
let clock = 1000, on = true, broken = false;
const C = bootCinder({
    now: () => clock, pluginEnabled: () => on,
    settingGet: (p, k) => p === "Cinder" && k === "welcomeSeen" ? "true" : stored.get(`${p}.${k}`), settingSet: (p, k, v) => { stored.set(`${p}.${k}`, v); return true; },
    nativeHelpers: p => p === "ShikiCodeblocks" ? '["setPalette"]' : "[]",
    nativeCall: (p, k, args) => { palettes.push(JSON.parse(args)[0]); return "true"; },
    themePluginColors: (p, json) => { backgrounds.push(JSON.parse(json)); return 1; },
    uiSet: (slot, json) => { slots.set(slot, json); },
}, { allowErrors: /could not load the theme/ });
globalThis.fetch = async url => {
    requests.push(url);
    if (answers.length) return answers.shift()();
    if (broken) throw new Error("no network");
    const light = url.includes("light");
    return { ok: true, text: async () => JSON.stringify({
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

const use = async name => {
    S.customTheme = "https://example.invalid/" + name + ".json";
    await settle();
};
const paint = () => [palettes.at(-1)?.[1], hex(backgrounds.at(-1)?.dark?.["background-code"])];
const hold = () => {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    answers.push(() => pending);
    return finish;
};
const sample = (keyword, bg) => new Response(JSON.stringify({
    colors: { "editor.background": bg },
    tokenColors: [{ scope: "keyword", settings: { foreground: keyword } }],
}));
const again = async () => { clock += 61000; await settle(); };
on = true;
broken = false;
S.customTheme = "https://example.invalid/good.json";
S.bgOpacity = 100;
C.syncOne("ShikiCodeblocks");
await settle();
const error = "The theme could not be loaded. Showing the previous theme.";
for (const [name, reply] of [
    ["status", () => new Response('{"message":"Unavailable"}', { status: 503 })],
    ["unrelated", () => new Response('{"message":"Not a theme"}')],
    ["rules", () => new Response('{"colors":{"editor.background":"#facade"},"tokenColors":[null]}')],
]) {
    const before = requests.length, last = paint();
    answers.push(reply);
    await use(name);
    check(name + ": report the failure", text().startsWith(error), true);
    check(name + ": preview keeps the previous theme", [colorOf("function"), backs()], [last[0]?.slice(1) + "ff", [last[1]]]);
    check(name + ": keep both colors until the retry", [paint(), requests.length - before], [last, 1]);
    answers.push(() => sample("#ffaa00", "#f0efef"));
    await again();
    check(name + ": retry with a fresh download", [requests.length - before, paint(), colorOf("function")], [2, ["#ffaa00", "f0efefff"], "ffaa00ff"]);
    answers.length = 0;
}

const first = hold();
await use("slow");
check("preview while waiting", text().startsWith("Loading the theme..."), true);
await use("good");
answers.push(() => sample("#0000cc", "#000044"));
await use("slow");
first(sample("#cc0000", "#440000"));
await settle();
check("older reply cannot overwrite a newer theme", [paint(), colorOf("function")], [["#0000cc", "000044ff"], "0000ccff"]);
await use("good");
await use("slow");
check("older reply cannot replace the cache", paint(), ["#0000cc", "000044ff"]);

const earlier = hold();
await use("restart");
on = false; C.syncOne("ShikiCodeblocks");
await settle();
answers.push(() => sample("#22aa44", "#111222"));
on = true; C.syncOne("ShikiCodeblocks");
await settle();
earlier(sample("#aa4455", "#eeeeee"));
await settle();
check("a reply from before stop cannot win after restart", paint(), ["#22aa44", "111222ff"]);

const offline = requests.length;
broken = true;
await use("good");
check("a cached theme works offline", [paint(), requests.length - offline], [["#569cd6", "101010ff"], 0]);
await use("unreachable");
for (let i = 0; i < 4; i++) {
    await use("good");
    await use("unreachable");
    S.bgOpacity = 10 + i;
    S.tryDiscordHighlighter = i % 3;
    C.settingsExpanded("ShikiCodeblocks", true);
    await settle();
}
check("one failed download per minute even across changes", [requests.length - offline, text().startsWith(error)], [1, true]);
await again();
check("a retry after a minute", requests.length - offline, 2);
on = false; C.syncOne("ShikiCodeblocks");
await again();
check("stop cancels the retry", requests.length - offline, 2);
check("stop restores the original colors", [palettes.at(-1), backgrounds.at(-1)], [null, {}]);
done();
