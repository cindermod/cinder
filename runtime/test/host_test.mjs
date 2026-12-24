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
    // Asked by the runtime itself, in no feature (httpFallback, wholeBudget: the desktop core's own, for a call cut off;
    // devLog: plugin-dev.log; changesHeld, accountConnected: cinder/accounts.js, no and yes where they are missing;
    // userPluginQuestions, userPluginAnswer, readyMissed: only the desktop core has a folder for user plugins). hoverEnd: macOS doesn't
    // have it, and @components/Button looks whether it is there, so it must get no stand-in and must not make a feature "no".
    // accountPanelCards: where the account panel's slot is, which a host without cards there needn't say (SpotifyControls asks if it does).
    const own = new Set(["hostInfo", "hoverEnd", "accountPanelCards", "httpFallback", "devLog", "httpGuarded", "wholeBudget", "commandNames", "guildOpen",
        "changesHeld", "accountConnected", "userPluginQuestions", "userPluginAnswer", "readyMissed"]);
    for (const n of ["vencordApps", "readVencordSettings"]) own.add(n);   // Linux only, for the welcome (js/cinder/welcome.js)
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
    // message.cancel, menu.guild: only where the core says its hooks are in (ui/composer.cpp, ui/nav_menus.cpp)
    check("old core: every feature there but two that it doesn't answer for", C.host.features().filter(f => !C.host.has(f)), ["message.cancel", "menu.guild"]);
    check("old core: a hook of a plugin's own is there", C.host.state("hook.linkTrust"), "yes");
    check("old core: not a full host (it waits, it can't cancel)", C.host.full(), false);
    const c = await bundle("@utils/constants");
    check("old core: IS_WINDOWS", [c.IS_WINDOWS, c.IS_MAC, c.IS_LINUX, c.IS_MOBILE], [true, false, false, false]);
}

// ---- the desktop core with hostInfo (core/js.cpp n_host_info: no "features") --------------------
for (const [platform, want] of [["linux", [false, false, true]], ["macos", [false, true, false]], ["windows", [true, false, false]]]) {
    // the Windows core with its Enter hook in; the others without one (ui/composer.cpp is Windows only)
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64" }),
        composerAtEnter: () => platform === "windows", serverMenus: () => platform !== "macos" });
    const c = await bundle("@utils/constants");
    check(`desktop ${platform}: IS_WINDOWS, IS_MAC, IS_LINUX`, [c.IS_WINDOWS, c.IS_MAC, c.IS_LINUX], want);
    check(`desktop ${platform}: features by their functions`, C.host.features().filter(f => !C.host.has(f)), { windows: [], linux: ["message.cancel"], macos: ["message.cancel", "menu.guild"] }[platform]);
    const h = await bundle("cinder/host");
    check(`desktop ${platform}: cinder/host`, [h.hostPlatform(), h.hostHas("toast"), h.hostState("keys"), h.hostInfo().client], [platform, true, "yes", "phoenix"]);
}

// ---- hostInfo().states: what the desktop core's installs came to (core/health.h cinder_feature) -------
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
            Half: p({ name: "Half", start() { this.ran = true; }, renderMessageDecoration: () => "" }),
            Needs: p({ name: "Needs", start() { this.ran = true; }, requires: ["hook.Needs"] }),
            Keys: p({ name: "Keys", onKeyDown() { }, renderMessageDecoration: () => "" }),
            Either: p({ name: "Either", start() { this.ran = true; }, requires: [["text.messageHeader", "toast"]] }),
            Neither: p({ name: "Neither", start() { }, requires: [["text.messageHeader", "keys"]] }),
            Core: p({ name: "Core", required: true, requires: ["keys"], start() { this.ran = true; } }),
            Fine: p({ name: "Fine", choices: { "a.b": "c" } }),
        };
    ` });
    check("before the hooks: nothing is said to be missing", JSON.parse(C.hostReady()), []);
    states = { "hook.Native": "missing", "hook.Half": "missing", "hook.Needs": "missing", "hook.Fine": "yes", "keys": "no", "text.messageHeader": "no", "toast": "yes", "fetch": "yes", "rest": "maybe" };
    const before = JSON.stringify([...saved]);
    const lacks = Object.fromEntries(JSON.parse(C.hostReady()).map(p => [p.name, p]));
    check("a plugin that is all native.cpp", lacks.Native, { name: "Native", off: "Does nothing on this version of Discord", note: "" });
    check("... or requires it", lacks.Needs.off, "Does nothing on this version of Discord");
    check("one that only lost a part keeps its switch and says which", lacks.Half,
        { name: "Half", off: "", note: "Not available on this platform: text and icons after the time of a message\nDoesn't work with this version of Discord: its own change inside Discord" });
    check("every way in is gone: each is named", lacks.Keys.off, "Not available on this platform: text and icons after the time of a message; keyboard shortcuts");
    check("a list in requires: one of them is enough", [lacks.Either.off, lacks.Neither.off], ["", "Not available on this platform: text and icons after the time of a message; keyboard shortcuts"]);
    check("a required plugin stays on, what works stays unmentioned", [lacks.Core.off, "Fine" in lacks], ["", false]);
    C.sync();
    check("only what can do something starts", Object.values(all).filter(p => p.started).map(p => p.name).sort(), ["Core", "Either", "Fine", "Half"]);
    check("the saved switches stay", JSON.stringify([...saved]), before);
    check("the page's data has it too", [describe(C).Native.off, describe(C).Native.unusable, describe(C).Fine.off], ["Does nothing on this version of Discord", true, undefined]);
    check("a state can't bring back a function that isn't there, and an unknown word is no state", [C.host.state("fetch"), C.host.state("rest")], ["no", "yes"]);
    check("not a phone: requests are still waited for, not cancelled", C.host.full(), false);
    check("not said to be broken by Discord", C.host.offWanted(), []);
}
{
    // The core loads cinder.js before its hooks go in, and says so when they are (core/js.cpp cinder_js_start).
    let hooked = false, states;
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", states }), composerAtEnter: () => hooked, serverMenus: () => hooked }, { hooksOut: true });
    const before = ["message.cancel", "menu.guild"].map(C.host.state);
    hooked = true;
    C.hostReady();
    check("what depends on a hook is known once the hooks are in", [before, ["message.cancel", "menu.guild"].map(C.host.state)], [["starting", "starting"], ["yes", "yes"]]);
    states = { "menu.guild": "missing" };
    C.hostReady();
    check("the core's own word for a menu counts, on its page too", [C.host.state("menu.guild"), C.host.state("message.cancel")], ["missing", "yes"]);
    states = undefined, hooked = false;
    C.hostReady();
    check("... and no when they didn't go in", ["message.cancel", "menu.guild"].map(C.host.state), ["no", "no"]);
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

done();
