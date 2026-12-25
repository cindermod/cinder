// Node test: what the host is and can do (js/cinder.js "the host"): hostInfo,
// the platform constants, cinder/host, stand-ins for missing functions, the lines on a plugin's
// settings page and the switch of a plugin that can't run, and hostChanged.
// FEATURES in js/cinder.js is checked against core/js.cpp, and against runtime/host/contract.json
// where that file is (the runtime/ios-plugins branch).
// Run: node runtime/test/host_test.mjs (needs npm install in runtime/tools).
import fs from "node:fs";
import path from "node:path";
import { NATIVE_NAMES, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const logs = [];
const base = { now: () => 1000, log: (level, text) => logs.push([level, text]) };
const info = (o) => () => JSON.stringify({ contract: 1, client: "react-native", arch: "arm64", ...o });
const describe = C => Object.fromEntries(JSON.parse(C.describe()).map(p => [p.name, p]));

// ---- the list of features --------------------------------------------------------------------
{
    const C = bootCinder(base);
    const listed = C.host.features().flatMap(f => C.host.functions(f));
    // Asked by the runtime itself, in no feature (httpFallback: the desktop core's own, for a call cut off; changesHeld, accountConnected: cinder/accounts.js, no and yes where they are missing;
    // userPluginQuestions, userPluginAnswer, readyMissed: only the desktop core has a folder for user plugins; hoverEnd: macOS doesn't have it, and @components/Button
    // looks whether it is there, so it must get no stand-in and must not make a feature "no")
    const own = new Set(["hostInfo", "hoverEnd", "guildOpen", "httpFallback", "httpGuarded", "changesHeld", "accountConnected", "commandNames", "userPluginQuestions", "userPluginAnswer", "readyMissed"]);
    const notListed = [...NATIVE_NAMES].filter(n => !listed.includes(n) && !own.has(n));
    // core/js.cpp's updater functions are named cinder_n_*, which the harness's table reader skips.
    check("every core/js.cpp function is in one feature", notListed, []);
    check("no function is in two features", listed.length, new Set(listed).size);
    const mac = bootCinder(base, { without: ["hoverEnd"] });
    check("a host without hoverEnd still has settings components", mac.host.has("settings.component"), true);
    check("a host without hoverEnd gets no stand-in for it", typeof globalThis.__native.hoverEnd, "undefined");
    const contract = path.join(R, "host", "contract.json");
    if (fs.existsSync(contract)) {
        const { features } = JSON.parse(fs.readFileSync(contract, "utf8"));
        check("the same features as contract.json", C.host.features(), features.map(f => f.id));
        for (const f of features) {
            check(`${f.id}: the functions of contract.json`, C.host.functions(f.id), f.functions);
            check(`${f.id}: the words of contract.json`, C.host.words(f.id), f.what.split(". ")[0].replace(/\.$/, "").replace(/^./, c => c.toLowerCase()));
        }
    } else ok("contract.json is not on this branch: only checked against core/js.cpp", true);
}

// ---- a desktop core from before hostInfo (the harness: hostInfo answers undefined) -------------
{
    const C = bootCinder(base);
    check("old core: Windows", C.host.platform(), "windows");
    check("old core: no hostInfo", C.host.info(), null);
    // message.cancel: only where the core says its Enter hook is in (composerAtEnter, ui/composer.cpp)
    check("old core: every feature there but cancelling at Enter", C.host.features().filter(f => !C.host.has(f)), ["message.cancel"]);
    check("old core: a hook of a plugin's own is there", C.host.state("hook.linkTrust"), "yes");
    check("old core: not a full host (it waits, it can't cancel)", C.host.full(), false);
    const c = await bundle("@utils/constants");
    check("old core: IS_WINDOWS", [c.IS_WINDOWS, c.IS_MAC, c.IS_LINUX, c.IS_MOBILE], [true, false, false, false]);
}

// ---- the desktop core with hostInfo (core/js.cpp n_host_info: no "features") --------------------
for (const [platform, want] of [["linux", [false, false, true]], ["macos", [false, true, false]], ["windows", [true, false, false]]]) {
    // the Windows and Linux cores with their Enter hook in; the Mac one has none (ui/composer.cpp)
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64" }),
        composerAtEnter: () => platform !== "macos" });
    const c = await bundle("@utils/constants");
    check(`desktop ${platform}: IS_WINDOWS, IS_MAC, IS_LINUX`, [c.IS_WINDOWS, c.IS_MAC, c.IS_LINUX], want);
    check(`desktop ${platform}: features by their functions`, C.host.features().filter(f => !C.host.has(f)), platform === "macos" ? ["message.cancel"] : []);
    const h = await bundle("cinder/host");
    check(`desktop ${platform}: cinder/host`, [h.hostPlatform(), h.hostHas("toast"), h.hostState("keys"), h.hostInfo().client], [platform, true, "yes", "phoenix"]);
}

// ---- hostInfo().states: what the desktop core's installs came to (core/features.h) -------------------
{
    let states;   // none until the hooks have gone in, after the plugins were defined
    const saved = new Map([["Native.enabled", "true"], ["Half.enabled", "true"], ["Fine.enabled", "true"], ["Needs.enabled", "true"], ["Keys.enabled", "true"], ["Either.enabled", "true"]]);
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", ...(states && { states }) }),
        pluginEnabled: p => saved.get(`${p}.enabled`) === "true", settingGet: (p, k) => saved.get(`${p}.${k}`), settingSet: (p, k, v) => saved.set(`${p}.${k}`, v) }, { without: ["fetch"] });
    const { all } = await bundle({ ts: `
        import definePlugin from "@utils/types";
        const p = o => definePlugin({ description: "d", authors: [], ...o });
        export const all = {
            Native: p({ name: "Native", choices: { "a.b": "c" } }),
            Half: p({ name: "Half", start() { this.ran = true; }, renderMessageDecoration: () => "", uses: ["image.paint", "toast", "color.voice"] }),
            Needs: p({ name: "Needs", start() { this.ran = true; }, requires: ["hook.Needs"] }),
            Keys: p({ name: "Keys", onKeyDown() { }, renderMessageDecoration: () => "" }),
            Either: p({ name: "Either", start() { this.ran = true; }, requires: [["text.messageHeader", "toast"]] }),
            Neither: p({ name: "Neither", start() { }, requires: [["text.messageHeader", "keys"]] }),
            Core: p({ name: "Core", required: true, requires: ["keys"], start() { this.ran = true; } }),
            Fine: p({ name: "Fine", choices: { "a.b": "c" } }),
            Odd: p({ name: "Odd", start() { }, uses: ["hook.\\u202eother\\n" + "x".repeat(100), ...Array.from({ length: 30 }, (_, i) => "hook." + i)] }),
        };
    ` });
    check("before the hooks: nothing is said to be missing", JSON.parse(C.hostReady()), []);
    states = { "hook.Native": "missing", "hook.Half": "missing", "hook.Needs": "missing", "hook.Fine": "yes", "keys": "no", "text.messageHeader": "no", "toast": "yes", "fetch": "yes", "rest": "maybe", "image.paint": "no" };
    const before = JSON.stringify([...saved]);
    const lacks = Object.fromEntries(JSON.parse(C.hostReady()).map(p => [p.name, p]));
    check("a plugin that is all native.cpp", lacks.Native,
        { name: "Native", on: true, user: false, off: "Does nothing on this version of Discord: Cinder can't find what it changes there. It starts by itself once this works", part: "", note: "" });
    check("... or requires it", lacks.Needs.off, lacks.Native.off);
    check("one that only lost a part keeps its switch and says which", lacks.Half,
        { name: "Half", on: true, user: false, off: "", part: "Works in part on Linux so far: see its page",
            note: "Not available on Linux yet: text and icons after the time of a message\nNot available on Linux yet: pictures in what Cinder shows: avatars, icons and previews\nDoesn't work with this version of Discord: what it changes inside Discord" });
    check("every way in is gone: each is named", lacks.Keys.off, "Does nothing on Linux yet. Missing: text and icons after the time of a message; keyboard shortcuts. It starts by itself once this works");
    check("a list in requires: one of them is enough", [lacks.Either.off, lacks.Neither.off], ["", "Does nothing on Linux yet. Missing: text and icons after the time of a message; keyboard shortcuts"]);
    check("one that isn't on is told apart", [lacks.Neither.on, lacks.Core.on], [false, true]);
    check("a required plugin stays on, what works stays unmentioned", [lacks.Core.off, "Fine" in lacks], ["", false]);
    const odd = lacks.Odd.note.split("\n");
    check("what a plugin wrote there can't turn or flood the page", [odd[0], odd.length], [`Not available on Linux yet: its own change inside Discord (other ${"x".repeat(54)}...)`, 20]);
    C.sync();
    check("only what can do something starts", Object.values(all).filter(p => p.started).map(p => p.name).sort(), ["Core", "Either", "Fine", "Half"]);
    check("the saved switches stay", JSON.stringify([...saved]), before);
    check("the page's data has it too", [describe(C).Native.off, describe(C).Native.unusable, describe(C).Fine.off], [lacks.Native.off, true, undefined]);
    check("a state can't bring back a function that isn't there, and an unknown word is no state", [C.host.state("fetch"), C.host.state("rest")], ["no", "yes"]);
    check("not a phone: requests are still waited for, not cancelled", C.host.full(), false);
    check("not said to be broken by Discord, but wanted", [C.host.offWanted(), C.host.absentWanted().map(p => p.name)], [[], ["Native", "Needs", "Keys"]]);
    states = { ...states, "hook.Native": "yes", "hook.Half": "yes", "text.messageHeader": "yes", "image.paint": "yes" };
    const later = Object.fromEntries(JSON.parse(C.hostReady()).map(p => [p.name, p]));
    check("the hook lands: the same plugins work, with nothing changed in them", ["Native" in later, "Half" in later, later.Keys.off, describe(C).Native.off], [false, false, "", undefined]);
}
// ... on Windows (and any desktop but Linux) they are words only: a hook wrongly called missing must not take a plugin away.
{
    const lost = { "hook.Native": "missing", "hook.Half": "missing", "hook.Needs": "missing", "keys": "missing", "text.messageHeader": "missing", "toast": "missing" };
    const run = async (platform, states) => {
        const started = globalThis.startedHere = [];
        const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64", ...(states && { states }) }), pluginEnabled: () => true, settingGet: () => "true" });
        await bundle({ ts: `
            import definePlugin from "@utils/types";
            const p = o => definePlugin({ description: "d", authors: [], start() { globalThis.startedHere.push(o.name); }, ...o });
            p({ name: "Native", choices: { "a.b": "c" } });
            p({ name: "Half", requires: ["toast"], renderMessageDecoration: () => "", onKeyDown() { } });
            p({ name: "Needs", requires: ["hook.Needs"], protects: "what you type" });
            p({ name: "Ways", start() { }, renderMessageDecoration: () => "", onKeyDown() { } });
            p({ name: "Fine" });
        ` });
        const said = Object.fromEntries(JSON.parse(C.hostReady()).map(p => [p.name, p]));
        C.sync();
        const names = ["Native", "Half", "Needs", "Ways", "Fine"], page = describe(C);
        return { C, said, page, started: started.toSorted(), locked: names.filter(n => page[n].unusable || page[n].off || said[n]?.off), usable: names.filter(n => C.host.usable(C.plugins.find(p => p.name === n))) };
    };
    for (const platform of ["windows", "macos"]) {
        const w = await run(platform, lost), before = await run(platform);
        check(`${platform}: hooks reported missing: every plugin has its switch and starts`, [w.locked, w.usable, w.started], [[], ["Native", "Half", "Needs", "Ways", "Fine"], ["Fine", "Half", "Native", "Needs"]]);
        check("... as without the report, and a plugin that asks gets the same answer too", [before.started, before.C.host.state("keys"), before.said], [w.started, w.C.host.state("keys"), {}]);
        check("... the card says it", ["Native", "Half", "Needs", "Ways", "Fine"].map(n => w.said[n]?.part),
            ["Works in part on this version of Discord: see its page", ...Array(3).fill("May do nothing on this version of Discord: see its page"), undefined]);
        check("... and the page what is missing", [w.said.Needs.note, w.page.Needs.notes, w.said.Ways.note.split("\n").length],
            ["Doesn't work with this version of Discord: what it changes inside Discord", ["Doesn't work with this version of Discord: what it changes inside Discord"], 2]);
        check("... and nobody is told that they can't do anything", w.C.host.absentWanted(), []);
    }
    const l = await run("linux", lost);
    check("linux: the same report takes the switch of what lost all its ways in", [l.locked, l.started], [["Half", "Needs", "Ways"], ["Fine", "Native"]]);
}
{
    // The core loads the plugins before its hooks go in: the state is the one now, not the one at start.
    let on = false;
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64" }), composerAtEnter: () => on });
    const h = await bundle("cinder/host");
    check("before the Enter hook: no message.cancel", [C.host.state("message.cancel"), h.hostHas("message.cancel")], ["no", false]);
    on = true;
    check("the Enter hook went in after that: message.cancel", [C.host.state("message.cancel"), h.hostHas("message.cancel")], ["yes", true]);
    on = false;
    check("it came out again: no message.cancel", h.hostHas("message.cancel"), false);
    // What the installs came to (states) says why it isn't there; the hook itself still has the last word.
    const said = (state, at) => bootCinder({ ...base, composerAtEnter: () => at,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", states: { "message.cancel": state } }) }).host.state("message.cancel");
    check("with what the installs came to: message.cancel", [said("missing", false), said("no", false), said("yes", true), said("yes", false)], ["missing", "no", "yes", "no"]);
}
{
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, client: "phoenix" }) }, { without: ["toast", "keyWant"] });
    check("desktop core without a function: its feature is no", [C.host.state("toast"), C.host.state("keys"), C.host.state("clipboard")], ["no", "no", "yes"]);
    check("a hostInfo without a platform: unknown", C.host.platform(), "unknown");
}
{
    const C = bootCinder({ ...base, hostInfo: () => "{nope" }, { allowErrors: /hostInfo: not JSON/ });
    check("a hostInfo that isn't JSON: as an old core", [C.host.info(), C.host.platform()], [null, "windows"]);
}

// ---- a phone host: what it lists -------------------------------------------------------------
logs.length = 0;
let features = { "core": "yes", "toast": "yes", "menu.message": "starting", "keys": "no", "text.typing": "missing", "gateway.events": "yes", "settings.pages": "yes",
    "composer.stickerToDraft": "no", "message.authorColor": "yes" };
const stored = new Map();
const C = bootCinder({
    ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "ios", client: "react-native", arch: "arm64", features }),
    pluginEnabled: () => true, settingGet: (p, k) => stored.get(`${p}.${k}`), settingSet: (p, k, v) => stored.set(`${p}.${k}`, v),
}, { without: ["keyWant", "keyPressedWithin", "dropKeyCommands", "modalOpen", "modalClose", "notifLogAdd"] });
check("phone: states as listed, a feature not listed is no", ["toast", "menu.message", "keys", "text.typing", "rest"].map(C.host.state),
    ["yes", "starting", "no", "missing", "no"]);
check("phone: starting counts as there", [C.host.has("menu.message"), C.host.has("text.typing")], [true, false]);
check("phone: a full host", C.host.full(), true);
check("phone: ios, a phone", [C.host.platform(), (await bundle("@utils/constants")).IS_MOBILE], ["ios", true]);
check("phone: missing functions get a stand-in, ABSENT ones don't", [typeof globalThis.__native.keyWant, typeof globalThis.__native.modalOpen, globalThis.__native.notifLogAdd],
    ["function", "function", undefined]);

const { h1, h2, h3, h4, h5 } = await bundle({ ts: `
    import definePlugin from "@utils/types";
    import { showToast } from "@webpack/common";
    export const h1 = definePlugin({ name: "KeysOnly", description: "d", authors: [], onKeyDown() { } });
    export const h2 = definePlugin({ name: "Typing", description: "d", authors: [], start() { this.ready = true; }, typingDecorate: () => "" });
    export const h3 = definePlugin({ name: "Windowed", description: "d", authors: [],
        start() { this.opened = (globalThis.__native.modalOpen("{}")); this.again = globalThis.__native.modalClose(1); } });
    export const h4 = definePlugin({ name: "Speaks", description: "d", authors: [], requires: ["speech"], start() { } });
    export const h6 = definePlugin({ name: "OwnHook", description: "d", authors: [], requires: ["hook.OwnHook"], start() { this.ran = true; } });
    export const h5 = definePlugin({ name: "Toasts", description: "d", authors: [], start() { }, contextMenus: { message() { } } });
` });
C.sync();
const d = describe(C);
check("phone: a plugin nothing can start: off, can't be used, its line", [h1.started, d.KeysOnly.unusable, d.KeysOnly.notes],
    [false, true, ["Not available on this platform: keyboard shortcuts"]]);
check("phone: its saved setting stays", stored.has("KeysOnly.enabled"), false);
check("phone: something missing, but start() runs: on, with its line", [h2.started, d.Typing.unusable, d.Typing.notes],
    [true, undefined, ["Doesn't work with this version of Discord: the text of the typing indicator"]]);
{
    const { e1 } = await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const e1 = definePlugin({ name: "Empty", description: "d", authors: [], start() { }, stop() { }, typingDecorate: () => "" });
    ` });
    C.sync();
    check("phone: an empty start() starts nothing, so it is as without one", [e1.started, describe(C).Empty.unusable], [false, true]);
}
check("phone: a missing function does nothing, answers false, never throws", [h3.started, h3.opened, h3.again], [true, false, false]);
check("phone: logged once per plugin, with the feature", logs.filter(([l, t]) => l === "warn" && /Windowed/.test(t)).map(([l, t]) => [l, t]),
    [["warn", "[Windowed] Not available on this platform: a plugin’s own window: an element tree, text fields, pictures (__native.modalOpen)"]]);
check("phone: ... and its settings page says so", describe(C).Windowed.notes, ["Not available on this platform: a plugin’s own window: an element tree, text fields, pictures"]);
check("phone: requires a feature that isn't there: can't be used", [h4.started, describe(C).Speaks.unusable, describe(C).Speaks.notes],
    [false, true, ["Not available on this platform: speak a text aloud"]]);
check("phone: a plugin's own native.cpp is for desktops: not asked of a phone", d.OwnHook.unusable, undefined);
check("phone: everything there: no lines", [h5.started, "notes" in d.Toasts, "unusable" in d.Toasts], [true, false, false]);

// Hooks only some hosts have (#279 StickerPaste, #284 onChannelClick, #287 the author's colour): a
// plugin whose only way in is one the host says no to (or doesn't list) doesn't start, says so, and
// keeps its saved setting.
{
    const { s1, s2, s3, s4 } = await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const s1 = definePlugin({ name: "Sticky", description: "d", authors: [], stickerToDraft: () => true });
        export const s2 = definePlugin({ name: "ChanClick", description: "d", authors: [], onChannelClick() { } });
        export const s3 = definePlugin({ name: "Colors", description: "d", authors: [], userColor: () => "#fff" });
        export const s4 = definePlugin({ name: "Both", description: "d", authors: [], stickerToDraft: () => true, onChannelClick() { } });
    ` });
    stored.set("Sticky.enabled", true);
    C.sync();
    const e = describe(C);
    check("phone: stickerToDraft where the host says no: off, can't be used, its line", [s1.started, e.Sticky.unusable, e.Sticky.notes],
        [false, true, ["Not available on this platform: put a sticker picked in the sticker picker into the message box instead of sending it"]]);
    check("phone: ... its saved setting stays", stored.get("Sticky.enabled"), true);
    check("phone: onChannelClick where the host doesn't list channel.click: off, can't be used", [s2.started, e.ChanClick.unusable, e.ChanClick.notes],
        [false, true, ["Not available on this platform: a click on a channel in a server’s channel list, which a plugin can take over"]]);
    check("phone: userColor with message.authorColor but no color.user: runs, says what is missing", [s3.started, e.Colors.unusable, e.Colors.notes],
        [true, undefined, ["Not available on this platform: the colour of a name where Discord doesn’t use the role colour"]]);
    check("phone: neither hook there: can't be used", [s4.started, e.Both.unusable], [false, true]);
    const keep = globalThis.__native;
    const D = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix" }) });
    check("desktop: the three hooks are there", ["composer.stickerToDraft", "channel.click", "message.authorColor"].map(D.host.state), ["yes", "yes", "yes"]);
    globalThis.__cinder = C; globalThis.__native = keep;   // back to the phone
}

// The host's answer changes: keyboard shortcuts come (a phone with a keyboard), speech too.
features = { ...features, keys: "yes", speech: "yes" };
C.hostChanged();
check("hostChanged: the plugins that can run now start", [h1.started, h4.started], [true, true]);
check("hostChanged: their lines are gone", [describe(C).KeysOnly.notes, describe(C).Speaks.notes], [undefined, undefined]);
features = { ...features, keys: "missing" };
C.hostChanged();
check("hostChanged: one that can't run any more stops", [h1.started, describe(C).KeysOnly.notes], [false, ["Doesn't work with this version of Discord: keyboard shortcuts"]]);

// What hostInfo() hands out can't change what Cinder believes: a plugin that edits it (or tries to)
// doesn't make a feature there, and doesn't start another plugin.
{
    const { hostInfo: info } = await bundle("cinder/host");
    const got = info();
    try { got.features.keys = "yes"; } catch { }
    try { got.platform = "windows"; } catch { }
    C.sync();
    check("hostInfo(): a plugin editing it changes nothing", [C.host.state("keys"), C.host.platform(), h1.started, got.features.keys], ["missing", "ios", false, "missing"]);
    check("hostInfo(): frozen, the features too", [Object.isFrozen(got), Object.isFrozen(got.features)], [true, true]);
}


// ---- the desktop core on Windows ARM64: hooks into Phoenix part by part (hostInfo hookFeatures) ----
for (const [label, hookFeatures] of [["arm64, hooks off", { "gateway.events": false, "gateway.rewrite": false, "gateway.send": false,
        "gateway.inject": false, "http.request": false, "http.response": false, "http.block": false, "http.url": false, "message.send": false,
        "message.cancel": false, "composer.refuse": false, "commands": false, "rest": false }],
    ["arm64, hooks on", { "gateway.events": true, "gateway.rewrite": true, "gateway.send": true, "gateway.inject": true, "http.request": true,
        "http.response": true, "http.block": true, "http.url": false, "message.send": true, "message.cancel": false, "composer.refuse": false,
        "commands": false, "rest": true }],
    ["x64", undefined]]) {
    const tag = label.replace(/\W/g, "");
    const C = bootCinder({ ...base, pluginEnabled: () => true, composerAtEnter: () => !hookFeatures,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: hookFeatures ? "arm64" : "x64", ...(hookFeatures ? { hookFeatures } : {}) }) });
    const m = await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const g = definePlugin({ name: "Guard${tag}", description: "d", authors: [], protects: "file names",
            start() { }, httpRequest: { "POST /channels/:id/messages"(b) { return b; } }, onBeforeMessageSend() { } });
        export const p = definePlugin({ name: "Plain${tag}", description: "d", authors: [], start() { this.ran = true; },
            gatewaySend: { PRESENCE_UPDATE(d) { return d; } } });
        definePlugin({ name: "Long${tag}", description: "d", authors: [], protects: Array(1000).fill("typing"),
            httpRequest: { "POST /channels/:id/messages"(b) { return b; } } });
    ` });
    C.sync();
    const d = describe(C);
    const guard = d[`Guard${tag}`], plain = d[`Plain${tag}`];
    if (label === "arm64, hooks off") {
        check(`${label}: the hook features are no`, ["gateway.send", "http.request", "message.send", "gateway.events", "rest"].map(C.host.state), ["no", "no", "no", "no", "no"]);
        check(`${label}: a plugin that protects something: off, can't be used, why`, [m.g.started, guard.unusable, guard.notes.at(-2)],
            [false, true, "Off here: it protects file names, and not all of what it needs for that is in on this platform yet"]);
        check(`${label}: ... a long list of that is cut`, d[`Long${tag}`].notes.find(n => n.startsWith("Off here")),
            `Off here: it protects ${Array(5).fill("that you are typing").join(", ")} and 995 more, and not all of what it needs for that is in on this platform yet`);
        check(`${label}: ... and its missing ways in are named`, guard.notes.filter(n => n.startsWith("Not available")).length >= 2, true);
        check(`${label}: an ordinary plugin with start(): on, with its line`, [m.p.started, "unusable" in plain, plain.notes],
            [true, false, ["Not available on this platform: change what Discord sends to the gateway (presence, voice state)"]]);
    } else if (label === "arm64, hooks on") {
        check(`${label}: what is in is yes, the rest no`, ["gateway.send", "http.request", "message.send", "rest", "http.url"].map(C.host.state), ["yes", "yes", "yes", "yes", "no"]);
        check(`${label}: the protecting plugin can run`, [m.g.started, "unusable" in guard], [true, false]);
    } else {
        check(`${label}: no hookFeatures: nothing changes`, [m.g.started, "unusable" in guard, "notes" in guard && guard.notes.some(n => n.startsWith("Off here")),
            C.host.state("http.request")], [true, false, false, "yes"]);
    }
}

// ---- ARM64: hostInfo read again once the hooks are in (core/js.cpp cinder_js_start: hostReread) ---
{
    const hooks = { "gateway.send": false, "http.request": false, "message.send": false };
    const C = bootCinder({ ...base, pluginEnabled: () => true,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "arm64", hookFeatures: hooks }) });
    const m = await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const g = definePlugin({ name: "GuardLater", description: "d", authors: [], protects: "file names",
            start() { this.ran = true; }, httpRequest: { "POST /channels/:id/messages"(b) { return b; } } });
    ` });
    check("before the hooks: the protecting plugin can't be used", describe(C).GuardLater.unusable, true);
    Object.assign(hooks, { "gateway.send": true, "http.request": true, "message.send": true });
    C.hostReread();
    check("hostReread: usable now, and nothing started by it", ["unusable" in describe(C).GuardLater, m.g.started], [false, false]);
    C.sync();
    check("... the core's own start then starts it", m.g.started, true);
}

done();
