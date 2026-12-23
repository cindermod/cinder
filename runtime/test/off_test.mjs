// Plugins that this version of Discord broke (core/broken.h): off, their saved switch untouched, the
// reason on their page, and one notice. The list itself is tested in broken_test.cpp.
// Run: node runtime/test/off_test.mjs
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok, R } from "./harness.mjs";

const saved = new Map();
async function session(off, { bar = true } = {}) {
    const notices = [], notifications = [], started = [];
    globalThis.startedHere = started;
    const C = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify({ contract: 1, platform: "windows", client: "phoenix", arch: "x64", ...(off ? { off } : {}) }),
        // core/settings.cpp: a blocked plugin is not enabled, whatever is saved
        pluginEnabled: (p, def) => typeof off?.plugins?.[p] === "string" ? false : saved.has(p + ".enabled") ? saved.get(p + ".enabled") === "true" : def,
        settingGet: (p, k) => saved.get(p + "." + k),
        settingSet: (p, k, v) => { saved.set(p + "." + k, v); return true; },
        noticeShow: (id, text) => { if (bar) notices.push(text); return bar; },
        notify: (title, body) => notifications.push(body),
    });
    await bundle({ ts: `
        import definePlugin from "@utils/types";
        const start = name => () => { globalThis.startedHere.push(name); };
        definePlugin({ name: "Pins", description: "d", authors: [], start: start("Pins") });
        definePlugin({ name: "Quiet", description: "d", authors: [], protects: "that you are typing", start: start("Quiet") });
        definePlugin({ name: "Dots", description: "d", authors: [], typingDecorate: () => "" });
        definePlugin({ name: "Unused", description: "d", authors: [], start: start("Unused") });
        definePlugin({ name: "Fine", description: "d", authors: [], start: start("Fine") });
        definePlugin({ name: "NoTrack", description: "d", authors: [], required: true, start: start("NoTrack") });
    ` }, { imports: BOOT_IMPORTS });
    C.sync();
    const page = Object.fromEntries(JSON.parse(C.describe()).map(p => [p.name, p]));
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "100000000000000001", username: "alice" } } }));
    return { C, notices, notifications, started, page, ready };
}
const fresh = (more = {}) => {
    saved.clear();
    for (const [k, v] of Object.entries({ "Cinder.welcomeSeen": "true", "Pins.enabled": "true", "Quiet.enabled": "true", "Dots.enabled": "true", "Fine.enabled": "true", ...more })) saved.set(k, v);
};

fresh();
let s = await session();
s.ready();
check("no list: everything as before", [s.started.toSorted(), s.notices, Object.values(s.page).some(p => "off" in p || "unusable" in p)],
    [["Fine", "NoTrack", "Pins", "Quiet"], [], false]);
check("no list: a desktop core still lists no features", [s.C.host.full(), s.C.host.state("text.typing")], [false, "yes"]);

fresh();
const before = JSON.stringify([...saved]);
s = await session({ plugins: { Pins: "Discord changed its list of chats.", Quiet: "", Unused: "x", NoTrack: "x" }, features: { "text.typing": "Discord draws it in another way" } });
check("listed plugins don't start; the others and required ones do", s.started.toSorted(), ["Fine", "NoTrack"]);
check("the page says why", [s.page.Pins.off, s.page.Pins.unusable], ["Off in this version of Discord: Discord changed its list of chats. It comes back by itself.", true]);
check("without a reason", s.page.Quiet.off, "Off in this version of Discord. It comes back by itself.");
check("a plugin that only works through a listed feature", s.page.Dots.off, "Off in this version of Discord: Discord draws it in another way. It comes back by itself.");
check("not on the others", ["off" in s.page.Fine, "off" in s.page.NoTrack], [false, false]);
check("the rest of the desktop core stays there", [s.C.host.full(), s.C.host.state("toast"), s.C.host.state("text.typing")], [false, "yes", "missing"]);
check("nothing saved changes", JSON.stringify([...saved]), before);
check("no notice before the connection", s.notices, []);
s.ready(); s.ready();
check("one notice: the plugins that were on, and what isn't protected", s.notices,
    ["This version of Discord broke Pins, Quiet and Dots, so they are off for now and come back by themselves. Not protected until then: that you are typing (Quiet)."]);
check("the switches are still saved as on", ["Pins", "Quiet", "Dots"].map(p => saved.get(p + ".enabled")), ["true", "true", "true"]);

s = await session({ plugins: { Pins: "", Quiet: "" }, features: { "text.typing": "" } });
s.ready();
check("not again at the next start", s.notices, []);
s = await session({ plugins: { Pins: "", Quiet: "", Fine: "" }, features: { "text.typing": "" } });
s.ready();
check("a new one is told alone", s.notices, ["This version of Discord broke Fine, so it is off for now and comes back by itself."]);
s = await session();
s.ready();
check("list gone: all on again, nothing to say", [s.started.toSorted(), s.notices, saved.get("Cinder.offTold")], [["Fine", "NoTrack", "Pins", "Quiet"], [], "[]"]);
s = await session({ plugins: { Pins: "" } });
s.ready();
check("broken again later: told again", s.notices.length, 1);

fresh();
s = await session({ plugins: { Pins: "" } }, { bar: false });
s.ready();
ok("no notice bar: a notification", s.notifications.length === 1 && s.notifications[0].includes("Pins"));

for (const off of ["x", [], { plugins: "x", features: ["y"] }, { plugins: { Pins: 1 } }, null]) {
    fresh();
    s = await session(off);
    check(`a list of the wrong shape changes nothing: ${JSON.stringify(off)}`, s.started.toSorted(), ["Fine", "NoTrack", "Pins", "Quiet"]);
}

{
    // The core reads describe() before its hooks are in, and a plugin that is off there stays off: one whose
    // server menu is still to come isn't.
    let hooked = false;
    const C = bootCinder({
        hostInfo: () => JSON.stringify({ contract: 1, platform: "linux", client: "phoenix", arch: "x64", off: { features: { "menu.message": "x" } } }),
        pluginEnabled: () => true, serverMenus: () => hooked,
    }, { hooksOut: true });
    await bundle({ ts: `
        import definePlugin from "@utils/types";
        definePlugin({ name: "Menus", description: "d", authors: [], contextMenus: { message() {}, "guild-context"() {} } });
    ` }, { imports: BOOT_IMPORTS });
    const off = () => "off" in JSON.parse(C.describe())[0];
    const before = off();
    C.hostReady();
    const without = off();
    hooked = true;
    C.hostReady();
    check("a plugin with a menu that works isn't off, also before the hooks are in", [before, without, off()], [false, true, false]);
}

{
    const { offText } = await bundle("cinder/offNotice");
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `P${i}`, protects: i === 6 ? "file names" : "" }));
    check("many: shortened, but what isn't protected is always named", offText(many),
        "This version of Discord broke P0, P1, P2, P3 and 3 more plugins, so they are off for now and come back by themselves. Not protected until then: file names (P6).");
}

// CINDER_SAFE=1 (core/settings.cpp cinder_safe_mode; test/broken_test.cpp runs that half): the core says of every plugin that
// it is off, so only the required ones start, and core/js.cpp puts why on every other one's page and runs no file of the user's.
{
    const saved = new Map([["Fine.enabled", "true"]]), before = JSON.stringify([...saved]);
    const C = bootCinder({ now: () => 1000, pluginEnabled: () => false, settingGet: (p, k) => saved.get(`${p}.${k}`), settingSet: (p, k, v) => saved.set(`${p}.${k}`, v) });
    await bundle({ ts: `
        import definePlugin from "@utils/types";
        export const Fine = definePlugin({ name: "Fine", description: "d", authors: [], enabledByDefault: true, start() { } });
        export const Core = definePlugin({ name: "Core", description: "d", authors: [], required: true, start() { } });
    ` });
    C.sync();
    check("safe mode: only what is required starts, and no choice changes", [C.plugins.filter(p => p.started).map(p => p.name), JSON.stringify([...saved])], [["Core"], before]);
    const js = fs.readFileSync(path.join(R, "core/js.cpp"), "utf8").replace(/\r\n/g, "\n"), load = js.slice(js.indexOf("void load_user_plugins("), js.lastIndexOf("JSValue n_user_plugin_questions("));
    ok("its page says why", js.includes('if (cinder_safe_mode() && !p.value("required", false)) d.off = kCinderSafeOff;'));
    ok("no file of the user's runs or is asked about", load.indexOf("if (safe && u.what == Load::Run) u.what = Load::Off;") < load.indexOf("run_user_plugin(u)") && load.includes("if (safe && u.what == Load::Run)") && load.includes("if (u.what == Load::Ask && !safe)"));
    ok("the record of them is made from the saved switches", load.includes('safe ? cinder_setting_bool(name.c_str(), "enabled", false) : cinder_plugin_enabled('));
}

// core/broken.cpp refuses the symbols that Settings, Updater and NoTrack work with: every symbol of those groups in
// patcher/cinder_symbols.py is refused, and a plugin's own is not.
{
    const cpp = fs.readFileSync(path.join(R, "core/broken.cpp"), "utf8").replace(/\r\n/g, "\n");
    const body = cpp.slice(cpp.indexOf("bool cinder_broken_needed_symbol("), cpp.indexOf("BrokenList cinder_broken_parse("));
    const strings = name => [...body.match(new RegExp(`${name}\\[\\] = \\{([^}]*)\\}`))[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
    const prefixes = strings("kPrefixes"), names = strings("kNames");
    const needed = n => n === "ui_site_settings_footer" || !/^ui_(site|node)_/.test(n) && (names.includes(n) || prefixes.some(p => n.startsWith(p)));
    const decls = fs.readFileSync(path.join(R, "../patcher/cinder_symbols.py"), "utf8").replace(/\r\n/g, "\n");
    const groups = [...decls.matchAll(/^    \("([^"]+)", \[\n([\s\S]*?)^    \]\),/gm)].map(m => [m[1], [...m[2].matchAll(/^        \("([^"]+)"/gm)].map(x => x[1])]);
    ok("the declarations were read", groups.length > 15, groups.length);
    const group = start => groups.find(([title]) => title.startsWith(start))?.[1] ?? [];
    for (const g of ["Startup safety", "Gateway:", "REST and async", "Settings:", "Native pages", "Notices:"])
        check(`needed, so refused: ${g}`, [group(g).length > 0, group(g).filter(n => !needed(n) && !n.startsWith("ws_buffer_"))], [true, []]);
    for (const g of ["Native plugins", "Plugin element sites", "Channel list", "Inline decorations", "Navigation menus", "Above the message text"])
        check(`can be turned off: ${g}`, [group(g).length > 0, group(g).filter(needed)], [true, g === "Plugin element sites" ? ["ui_site_settings_footer"] : []]);
    ok("toasts, and the settings footer, are kept", needed("toast_show") && needed("theme_current") && !needed("theme_resolve") && body.includes('name == "ui_site_settings_footer"'));
}
done();
