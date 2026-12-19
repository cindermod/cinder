// Node test: VcNarrator. Voice changes in your channel are said with the narrator (the native
// helper faked here), as Vencord's VcNarrator says them; your own mute and deafen come from the
// voice state updates Phoenix sends. Run: node runtime/test/vcnarrator_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(R, "tools", "package.json"))("esbuild");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cinder-vcnarrator-"));
const entry = path.join(tmp, "entry.js");
fs.writeFileSync(entry, `export { default as Plugin } from ${JSON.stringify(path.join(R, "plugins/vcNarrator/index.tsx"))};
export { SelectedChannelStore, AuthenticationStore } from "@webpack/common";
export { renderAll } from "cinder/ui";`);
const alias = { cinder: path.join(R, "js/cinder") };
for (const d of fs.readdirSync(path.join(R, "js"))) if (d.startsWith("@")) alias[d] = path.join(R, "js", d);
const bundle = path.join(tmp, "bundle.mjs");
await build({ entryPoints: [entry], bundle: true, format: "esm", outfile: bundle, alias, resolveExtensions: [".tsx", ".ts", ".js"], logLevel: "error", jsx: "transform", jsxFactory: "__cinder.h", jsxFragment: "__cinder.Fragment" });

const stored = new Map();
const uiSlots = new Map();
let said = [];
const VOICES = [
    { name: "Microsoft David Desktop", voiceURI: "HKLM\\...\\TTS_MS_EN-US_DAVID_11.0", lang: "en-US", default: false },
    { name: "Microsoft Zira Desktop", voiceURI: "HKLM\\...\\TTS_MS_EN-US_ZIRA_11.0", lang: "en-US", default: true },
];
const helpers = {
    voices: () => VOICES,
    speak: (text, voice, volume, rate) => { said.push({ text, voice, volume, rate }); return true; },
    stop: () => { stops++; return true; },
};
let stops = 0;
globalThis.__native = new Proxy({
    now: () => 1000, pluginEnabled: () => true, log: () => { },
    settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
    nativeHelpers: p => p === "VcNarrator" ? JSON.stringify(Object.keys(helpers)) : "[]",
    nativeCall: (p, name, args) => JSON.stringify(helpers[name](...JSON.parse(args))),
    uiSet: (slot, json) => uiSlots.set(slot, json),
}, { get: (t, k) => k in t ? t[k] : () => undefined });
new Function(fs.readFileSync(path.join(R, "js/cinder.js"), "utf8"))();
const C = globalThis.__cinder;
const { Plugin, SelectedChannelStore, AuthenticationStore, renderAll } = await import(pathToFileURL(bundle).href);

let n = 0, bad = 0;
const check = (name, got, want) => {
    n++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    process.stdout.write((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`) + "\n");
};
const flushTimers = () => { for (let i = 0; i < 3; i++) C.tick(); };
const G = "100", ME = "1", BOB = "2", ANN = "3";
const VC1 = "11", VC2 = "12", STAGE = "13";
const flux = (type, d) => C.flux(type, JSON.stringify({ op: 0, t: type, d }));
const vs = (user_id, channel_id, extra = {}) => flux("VOICE_STATE_UPDATE", {
    guild_id: G, user_id, channel_id, session_id: user_id === ME ? "my-session" : "s" + user_id,
    mute: false, deaf: false, self_mute: false, self_deaf: false, ...extra,
});
const sent = (channel_id, self_mute, self_deaf) =>
    C.intercept("send:4", JSON.stringify({ op: 4, d: { guild_id: G, channel_id, self_mute, self_deaf, self_video: false } }));
const texts = () => { flushTimers(); const t = said.map(s => s.text); said = []; return t; };

flux("READY", {
    session_id: "my-session",
    user: { id: ME, username: "inimi", global_name: "Inimi" },
    users: [{ id: BOB, username: "bob_the_builder", global_name: "Bob" }, { id: ANN, username: "ann", global_name: "Ann ✨" }],
    guilds: [{
        id: G, name: "cinder forge",
        channels: [{ id: VC1, name: "General", type: 2 }, { id: VC2, name: "Gaming", type: 2 }, { id: STAGE, name: "Stage", type: 13 }],
    }],
});
C.sync();
C.setSelected("10", G);   // viewing a text channel of the server (Vencord takes nicknames from the selected server)
said = [];

check("session id from READY", AuthenticationStore.getSessionId(), "my-session");
check("not in voice: others joining aren't said", (vs(BOB, VC1), texts()), []);
vs(BOB, null); said = [];

check("joining yourself: own name left out, as Vencord (\" joined\")", (vs(ME, VC1), texts()), [" joined"]);
check("SelectedChannelStore.getVoiceChannelId is your channel", SelectedChannelStore.getVoiceChannelId(), VC1);
check("someone joins your channel", (vs(BOB, VC1), texts()), ["bob_the_builder joined"]);
check("someone moves out of your channel", (vs(BOB, VC2), texts()), ["bob_the_builder moved to Gaming"]);
check("a move between two other channels isn't said", (vs(ANN, VC2), vs(ANN, null), texts()), []);
check("someone moves into your channel", (vs(BOB, VC1), texts()), ["bob_the_builder moved to General"]);
check("someone leaves", (vs(BOB, null), texts()), ["bob_the_builder left"]);
check("names are cleaned (emoji dropped)", (vs(ANN, VC1), texts()), ["ann joined"]);
check("a mute of someone else isn't said (as Vencord)", (vs(ANN, VC1, { self_mute: true }), texts()), []);

check("your own other session (phone) moving isn't said", (flux("VOICE_STATE_UPDATE", { guild_id: G, user_id: ME, channel_id: VC2, session_id: "phone", self_mute: false, self_deaf: false }), texts()), []);
vs(ME, VC1); said = [];

check("you move: said with the channel", (vs(ME, VC2), texts()), [" moved to Gaming"]);
Plugin.settings.store.sayOwnName = true;
check("sayOwnName: your name too", (vs(ME, VC1), texts()), ["inimi moved to General"]);
Plugin.settings.store.sayOwnName = false;

check("templates with display name and nickname", (Plugin.settings.store.joinMessage = "{{DISPLAY_NAME}} aka {{NICKNAME}} hopped in", vs(BOB, VC1, { member: { user: { id: BOB, username: "bob_the_builder", global_name: "Bob" }, nick: "Bobby" } }), texts()), ["Bob aka Bobby hopped in"]);
Plugin.settings.store.joinMessage = "{{USER}} joined";
check("an empty template says nothing", (Plugin.settings.store.leaveMessage = "", vs(BOB, null), texts()), []);
Plugin.settings.store.leaveMessage = "{{USER}} left";

sent(VC1, false, false); said = [];
check("you mute (Phoenix sends the toggle)", (sent(VC1, true, false), texts()), [" muted"]);
check("you unmute", (sent(VC1, false, false), texts()), [" unmuted"]);
check("you deafen (mute comes along): deafen is said", (sent(VC1, true, true), texts()), [" deafened"]);
check("you undeafen", (sent(VC1, false, false), texts()), [" undeafened"]);
check("joining another channel muted isn't a mute", (sent(VC2, true, false), texts()), []);
check("leaving isn't a mute either", (sent(null, false, false), texts()), []);

vs(ME, STAGE); said = [];
check("in a stage channel nothing is said", (vs(BOB, STAGE), texts()), []);
vs(BOB, null); vs(ME, null); said = [];

Plugin.settings.store.volume = 0.5;
Plugin.settings.store.rate = 2;
vs(ME, VC1);
const last = said.at(-1);
said = [];
check("volume, rate and the default voice go to the narrator", [last?.volume, last?.rate, last?.voice], [0.5, 2, VOICES[1].voiceURI]);
Plugin.settings.store.voice = VOICES[0].voiceURI;
check("a picked voice is used", (vs(BOB, VC1), said.at(-1)?.voice), VOICES[0].voiceURI);
said = [];
Plugin.settings.store.voice = "gone";
check("a voice that's gone falls back to the default", (vs(BOB, null), [said.at(-1)?.voice, Plugin.settings.store.voice]), [VOICES[1].voiceURI, VOICES[1].voiceURI]);

// A platform without the native side (macOS) gives an empty helper object: nothing is said, nothing throws.
// The About setting (a COMPONENT) as the plugin's settings modal draws it: each explanation is one
// run of text in a column, where it wraps to the modal's width (as a row of runs it ran past the
// modal's right edge). The example buttons keep their own boxes.
C.settingsExpanded("VcNarrator", true);
renderAll();
const about = JSON.parse(uiSlots.get("setting:VcNarrator:about") || "null");
const blocks = (about?.c ?? []).filter(k => k.t === "div" && k.c?.length === 1 && k.c[0].t === "text");
check("About: the two explanations are wrapping text blocks", blocks.slice(0, 2).map(b => [b.dir, b.c[0].s.slice(0, 24)]),
    [["col", "You can customise the sp"], ["col", "The special placeholders"]]);
check("About: the placeholders sentence is one run", blocks[1]?.c[0].s.startsWith("The special placeholders {{USER}}, {{DISPLAY_NAME}}, {{NICKNAME}} and {{CHANNEL}} will be replaced"), true);
const texts_ = t => t.t === "text" ? [t.s] : (t.c ?? []).flatMap(texts_);
check("About: the example sounds are still listed", ["Play Example Sounds", "Join", "Leave", "Move"].every(s => texts_(about ?? {}).includes(s)), true);
C.settingsExpanded("VcNarrator", false);

const realNative = globalThis.VencordNative;
globalThis.VencordNative = { pluginHelpers: { VcNarrator: Object.freeze({}) } };
let threw = null;
try { Plugin.stop?.(); Plugin.start(); said = []; vs(BOB, VC1); sent(VC1, true, false); flushTimers(); } catch (e) { threw = String(e); }
check("no native narrator: no error, nothing said", [threw, said.length], [null, 0]);
globalThis.VencordNative = realNative;

Plugin.stop();
check("stopped: the native narrator drops what is queued and being said", stops, 1);
globalThis.VencordNative = { pluginHelpers: { VcNarrator: Object.freeze({ speak: () => true, voices: () => [] }) } };
let stopThrew = null;
try { Plugin.stop(); } catch (e) { stopThrew = e; }
check("a native narrator without stop (older build): stopping is fine", stopThrew, null);
globalThis.VencordNative = realNative;

process.stdout.write(`\n${n - bad}/${n} passed\n`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
