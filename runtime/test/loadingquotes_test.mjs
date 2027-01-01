// Node test: LoadingQuotes and @api/LoadingQuotes. The plugin hands the connecting screen the pool
// Vencord's mutateQuotes makes (its presets, your own quotes, Discord's tips kept or not) through
// __native.loadingQuotes (core/loading_quotes.cpp), again on every settings change, and takes it
// away when it stops. Run: node runtime/test/loadingquotes_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const stored = new Map();
const slots = new Map();
const sent = [];
let supported = true;
let enabled = true;
let windows = true;
const warnings = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: () => enabled,
    uiSet: (slot, tree) => slots.set(slot, tree),
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    loadingQuotesPlatform: () => windows,
    log: (level, msg) => { if (/warn/i.test(String(level)) || /no quotes shown/.test(String(msg))) warnings.push(String(msg)); },
    loadingQuotes: json => {
        if (json === undefined) return supported;
        sent.push(JSON.parse(json));
        return supported;
    },
}, { allowErrors: false });
// One bundle, so the plugin and the test share @api/LoadingQuotes (as plugins do in Cinder).
const [{ default: Plugin, quotePool }, api, { renderAll }] = await bundle(["plugins/loadingQuotes/index.ts", "js/@api/LoadingQuotes.js", "cinder/ui"]);
C.sync();

const last = () => sent[sent.length - 1];
const mine = () => last()?.LoadingQuotes;

check("started: one push, Discord's tips out (Vencord's default)", [sent.length >= 1, mine()?.discord], [true, false]);
check("the preset quotes, comments and blank lines skipped", [mine().quotes.includes("Explode"), mine().quotes.some(q => q.startsWith("#") || !q.trim())], [true, false]);
check("presets as Vencord's: 35 lines less the comment", mine().quotes.length, 35);

Plugin.settings.store.additionalQuotes = "one|two||three";
check("own quotes added on change, empty parts dropped", mine().quotes.slice(-3), ["one", "two", "three"]);
Plugin.settings.store.additionalQuotesDelimiter = ";";
check("another delimiter: the text is one quote now", mine().quotes.slice(-1), ["one|two||three"]);
Plugin.settings.store.enablePluginPresetQuotes = false;
check("presets off: only own quotes", mine().quotes, ["one|two||three"]);
Plugin.settings.store.additionalQuotes = "";
check("nothing left: Vencord's buffoon quote", mine().quotes, ["Did you really disable all loading quotes? What a buffoon you are..."]);
Plugin.settings.store.enableDiscordPresetQuotes = true;
check("Discord's tips kept, nothing of ours: empty pool, Discord's tips only", [mine().quotes, mine().discord], [[], true]);
Plugin.settings.store.enablePluginPresetQuotes = true;
check("Discord's and the presets together", [mine().quotes.length, mine().discord], [35, true]);

check("quotePool matches Vencord's order: presets, then own", quotePool({ enablePluginPresetQuotes: true, enableDiscordPresetQuotes: false, additionalQuotes: "x", additionalQuotesDelimiter: "|" }).quotes.slice(-1), ["x"]);

// A second source through the API: both are sent, each under its id.
check("another source", [api.setLoadingQuotes("Other", ["a", 5, "", "b"]), Object.keys(last()).sort(), last().Other], [true, ["LoadingQuotes", "Other"], { quotes: ["a", "b"], discord: false }]);
api.removeLoadingQuotes("Other");
check("removed: only the plugin's left", Object.keys(last()), ["LoadingQuotes"]);
const before = sent.length;
api.removeLoadingQuotes("Never");
check("removing an unknown id sends nothing", sent.length, before);
check("supported asks native without setting", [api.loadingQuotesSupported(), sent.length], [true, before]);
let threw = false;
try { api.setLoadingQuotes("", ["x"]); } catch { threw = true; }
check("an empty id is refused", threw, true);

// Stopping the plugin takes its quotes away.
enabled = false;
C.sync();
check("stopped: its quotes removed", last(), {});
Plugin.settings.store.additionalQuotes = "after stop";
check("a settings change while off sends nothing", JSON.stringify(last()), "{}");

// The native pool keeps at most 1,000 quotes of 1,000 UTF-8 bytes each.
// Check what the plugin page says without sending a new pool while switched off.
const panel = () => {
    renderAll();
    return slots.get("setting:LoadingQuotes:limits") ?? "";
};
const config = Plugin.settings.store;
const pushes = sent.length;
C.settingsExpanded("LoadingQuotes", true);
config.enablePluginPresetQuotes = false;
config.enableDiscordPresetQuotes = false;
config.additionalQuotesDelimiter = "";
config.additionalQuotes = "one|two";
check("empty delimiter explains the default", panel().includes("|"), true);
check("empty delimiter uses vertical bar", quotePool(config).quotes, ["one", "two"]);
config.additionalQuotesDelimiter = "|";
config.additionalQuotes = "é".repeat(500);
check("exactly 1,000 bytes fits", panel().includes("skipped"), false);
config.additionalQuotes += "a";
check("one extra byte warns", panel().includes("skipped"), true);
check("no valid quote warns about Discord's own tips", panel().includes("own tips"), true);
config.additionalQuotes += "|short";
check("a valid quote removes the notice about Discord's tips", panel().includes("own tips"), false);
config.additionalQuotes = "🎲".repeat(250);
check("250 four-byte characters fit", panel().includes("skipped"), false);
config.additionalQuotes += "🎲";
check("a four-byte character past the limit warns", panel().includes("skipped"), true);
config.additionalQuotes = "q|".repeat(1000);
check("exactly 1,000 entries fit", panel().includes("first 1,000"), false);
config.enablePluginPresetQuotes = true;
check("the plugin presets count too", panel().includes("first 1,000"), true);
config.additionalQuotes = "q|".repeat(965) + "x".repeat(1001);
check("skipped quotes do not use a slot", panel().includes("first 1,000"), false);
check("discarded entries are still explained", panel().includes("skipped"), true);
config.enablePluginPresetQuotes = false;
config.additionalQuotes = "";
check("all inputs empty explains the fallback", panel().includes("fallback"), true);
config.enableDiscordPresetQuotes = true;
check("Discord tips clear the fallback notice", panel().includes("fallback"), false);
check("explaining the settings never publishes a pool", sent.length, pushes);
C.settingsExpanded("LoadingQuotes", false);

// A build without the hook: the plugin says so once per push (a warning, not an error).
supported = false;
enabled = true;
C.sync();
check("unsupported build: still sent (saved for later), reported as not shown", [!!mine(), api.loadingQuotesSupported()], [true, false]);
check("unsupported Windows build: says the build lacks it", warnings.some(w => /not found on this Discord build/.test(w)), true);

// Linux / macOS: the plugin says Windows only, not "not found on this build".
windows = false;
warnings.length = 0;
Plugin.settings.store.additionalQuotes = "on linux";
check("other platforms: Windows only", [api.loadingQuotesPlatformSupported(), warnings.some(w => /Windows only/.test(w)), warnings.some(w => /not found/.test(w))], [false, true, false]);

done();
