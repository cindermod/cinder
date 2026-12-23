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
    const own = new Set(["hostInfo"]);   // asked by the runtime itself, in no feature
    const notListed = [...NATIVE_NAMES].filter(n => !listed.includes(n) && !own.has(n));
    // core/js.cpp's updater functions are named cinder_n_*, which the harness's table reader skips.
    check("every core/js.cpp function is in one feature", notListed, []);
    check("no function is in two features", listed.length, new Set(listed).size);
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
    // the Windows core with its Enter hook in; the others without one (ui/composer.cpp is Windows only)
    const C = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64" }),
        composerAtEnter: () => platform === "windows" });
    const c = await bundle("@utils/constants");
    check(`desktop ${platform}: IS_WINDOWS, IS_MAC, IS_LINUX`, [c.IS_WINDOWS, c.IS_MAC, c.IS_LINUX], want);
    check(`desktop ${platform}: features by their functions`, C.host.features().filter(f => !C.host.has(f)), platform === "windows" ? [] : ["message.cancel"]);
    const h = await bundle("cinder/host");
    check(`desktop ${platform}: cinder/host`, [h.hostPlatform(), h.hostHas("toast"), h.hostState("keys"), h.hostInfo().client], [platform, true, "yes", "phoenix"]);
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

// ---- requires, on the desktop core and on a host that lists its features: every one, and one of several ----
{
    const plugin = (name, requires) => `export const ${name} = definePlugin({ name: "${name}", description: "d", authors: [], requires: ${requires}, start() { this.runs = true; }, contextMenus: { "user-context"() { }, "guild-context"() { } } });`;
    const several = `["rest", ["menu.user", "menu.guild"]]`;
    const load = async (host, list, options) => {
        const core = bootCinder({ ...base, hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", ...host }), pluginEnabled: () => true }, options);
        await bundle({ ts: `import definePlugin from "@utils/types"; ${Object.entries(list).map(e => plugin(...e)).join("\n")}` });
        core.sync();
        return Object.fromEntries(JSON.parse(core.describe()).filter(p => list[p.name]).map(p => [p.name, [!!core.plugins.find(x => x.name === p.name).started, !!p.unusable, p.notes ?? []]]));
    };
    check("desktop: one of several, all of them are there", (await load({}, { Several: several })).Several, [true, false, []]);
    const phone = async there => (await load({ platform: "ios", features: Object.fromEntries(there.map(f => [f, "yes"])) }, { Several: several })).Several;
    const words = globalThis.__cinder.host.words, no = f => `Not available on this platform: ${words(f)}`;
    check("one of the two is enough, and the other has its line", [await phone(["rest", "menu.user"]), await phone(["rest", "menu.guild"])], [[true, false, [no("menu.guild")]], [true, false, [no("menu.user")]]]);
    check("none: off, with a line for each", await phone(["rest"]), [false, true, [no("menu.user"), no("menu.guild")]]);
    check("one of them, but not what it needs besides", await phone(["menu.user"]), [false, true, [no("rest"), no("menu.guild")]]);
    check("a list of one is that one", [(await load({ features: { rest: "yes" } }, { One: `[["rest"]]` })).One.slice(0, 2), (await load({ features: { toast: "yes" } }, { One: `[["rest"]]` })).One.slice(0, 2)], [[true, false], [false, true]]);

    // A mistake never counts as there, also on a desktop core, which has everything there is.
    const mistakes = {
        Typo: [`["message.sent"]`, `there is no feature "message.sent" to require`],
        TypoInside: [`["rest", ["menu.user", "menu.server"]]`, `there is no feature "menu.server" to require`],
        Empty: [`["rest", []]`, "requires has an empty list in it"],
        Deeper: [`[[["rest"]]]`, `there is no feature ["rest"] to require`],
        NoName: [`[5]`, "there is no feature 5 to require"],
        NoList: [`"rest"`, "requires must be a list"],
    };
    for (const [where, host] of Object.entries({ desktop: {}, "a phone": { platform: "ios", features: { rest: "yes", "menu.user": "yes", "menu.guild": "yes" } } })) {
        logs.length = 0;
        const got = await load(host, Object.fromEntries(Object.entries(mistakes).map(([name, [requires]]) => [name, requires])), { allowErrors: / requires: / });
        for (const [name, [requires, words]] of Object.entries(mistakes))
            check(`${where}: requires: ${requires} is off, says why, and is in the log once`, [got[name], logs.filter(([l, t]) => l === "error" && t.startsWith(`${name} requires`)).map(([, t]) => t.includes(words))], [[false, true, [`A mistake in this plugin's file: ${words}`]], [true]]);
    }
    check("desktop: what no phone has is there", (await load({}, { Closed: `["signin", "cpp", "hook.linkTrust"]` })).Closed, [true, false, []]);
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
