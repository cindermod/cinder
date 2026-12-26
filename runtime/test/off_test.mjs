// Plugins that this version of Discord broke (core/broken.h): off, their saved switch untouched, the
// reason on their page, and one notice. The list itself is tested in broken_test.cpp.
// Run: node runtime/test/off_test.mjs
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, bootCinder, bundle, check, done, ok, R } from "./harness.mjs";

const saved = new Map();
async function session(off, { bar = true, useNative, states, platform = states ? "linux" : "windows", safe } = {}) {
    const toasts = [], ids = [], notices = [], notifications = [], started = [];
    globalThis.startedHere = started;
    const C = bootCinder({
        now: () => 1000,
        hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64", ...(off ? { off } : {}), ...(states ? { states } : {}), ...(safe ? { safe } : {}) }),
        // core/settings.cpp: a blocked plugin is not enabled, whatever is saved
        pluginEnabled: (p, def) => typeof off?.plugins?.[p] === "string" ? false : saved.has(p + ".enabled") ? saved.get(p + ".enabled") === "true" : def,
        settingGet: (p, k) => saved.get(p + "." + k),
        settingSet: (p, k, v) => { saved.set(p + "." + k, v); return true; },
        noticeShow: (id, text) => { if (bar) { notices.push(text); ids.push(id); } return bar; },
        toast: text => { toasts.push(text); return true; },
        notify: (title, body, id) => { notifications.push(body); ids.push(id); },
    });
    const { Settings } = await bundle({ ts: `
        export { Settings } from "@api/Settings";
        import definePlugin from "@utils/types";
        const start = name => () => { globalThis.startedHere.push(name); };
        definePlugin({ name: "Pins", description: "d", authors: [], start: start("Pins") });
        definePlugin({ name: "Quiet", description: "d", authors: [], protects: "that you are typing", start: start("Quiet") });
        definePlugin({ name: "Dots", description: "d", authors: [], typingDecorate: () => "" });
        definePlugin({ name: "Unused", description: "d", authors: [], start: start("Unused") });
        definePlugin({ name: "Fine", description: "d", authors: [], start: start("Fine") });
        definePlugin({ name: "NoTrack", description: "d", authors: [], required: true, start: start("NoTrack") });
    ` }, { imports: BOOT_IMPORTS });
    if (useNative) Settings.notifications.useNative = useNative;
    if (states) C.hostReady();
    C.sync();
    const page = Object.fromEntries(JSON.parse(C.describe()).map(p => [p.name, p]));
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "100000000000000001", username: "alice" } } }));
    return { C, toasts, ids, notices, notifications, started, page, ready };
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

check("shown isn't told: a bar can be missed", saved.get("Cinder.offTold"), undefined);
s = await session({ plugins: { Pins: "", Quiet: "" }, features: { "text.typing": "" } });
s.ready();
check("not closed: again at the next start", s.notices.length, 1);
s.C.noticeEvent(s.ids[0], "gone");
check("taken away by Discord: not told", saved.get("Cinder.offTold"), undefined);
s = await session({ plugins: { Pins: "", Quiet: "" }, features: { "text.typing": "" } });
s.ready();
s.C.noticeEvent(s.ids[0], "close");
s.ready();
check("closed: not again in this session", s.notices.length, 1);
s = await session({ plugins: { Pins: "", Quiet: "" }, features: { "text.typing": "" } });
s.ready();
check("not again at the next start", s.notices, []);
s = await session({ plugins: { Pins: "", Quiet: "", Fine: "" }, features: { "text.typing": "" } });
s.ready();
check("a new one is told alone", s.notices, ["This version of Discord broke Fine, so it is off for now and comes back by itself."]);
s.C.noticeEvent(s.ids[0], "close");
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
check("... told when it was clicked", [saved.get("Cinder.offTold"), (s.C.notificationClick(s.ids[0]), saved.get("Cinder.offTold"))], [undefined, '["Pins"]']);

fresh();
s = await session({ plugins: { Pins: "" } }, { bar: false, useNative: "never" });
s.ready();
check("only a toast is possible: told with it", [s.toasts.length, s.notifications.length, saved.get("Cinder.offTold")], [1, 0, '["Pins"]']);

// Plugins that can't do anything on this platform (hostInfo().states): the same, in a notice of their own.
fresh({ "Unused.enabled": "false" });
const states = { "text.typing": "no", "toast": "yes" };
s = await session(undefined, { states });
check("on Linux, a plugin that has nothing to work with: its page says so", [s.page.Dots.off, s.page.Dots.unusable, "off" in s.page.Fine],
    ["Does nothing on Linux yet. Missing: the text of the typing indicator. It starts by itself once this works", true, false]);
s.ready();
check("... one notice", s.notices, ["Dots can't do anything on Linux yet. The Plugins page says why. You chose it, so it starts by itself once Cinder can do it."]);
s.C.noticeEvent(s.ids[0], "close");
check("... told once it is closed, and its switch stays as saved", [saved.get("Cinder.absentTold"), saved.get("Cinder.offTold"), saved.get("Dots.enabled")], ['["Dots"]', undefined, "true"]);
s = await session({ plugins: { Dots: "" } }, { states });
s.ready();
check("... both reasons: only the broken one is said", [s.notices.length, s.notices[0].startsWith("This version of Discord broke Dots,")], [1, true]);
saved.set("Cinder.absentTold", '["Dots"]');
s = await session(undefined, { states });
s.ready();
check("... not at the next start", s.notices, []);
s = await session(undefined, { states: { "toast": "yes" }, safe: "asked" });
s.ready();
check("... and a start without plugins, which knows less, doesn't make it come back", [s.notices.filter(n => n.includes("Dots")), saved.get("Cinder.absentTold")], [[], '["Dots"]']);
s = await session(undefined, { states: { ...states, "text.typing": "yes" } });
s.ready();
check("... and nothing is off once it is there", ["off" in s.page.Dots, s.notices, saved.get("Cinder.absentTold")], [false, [], "[]"]);
s = await session(undefined, { states: { ...states, "text.typing": "missing" } });
s.ready();
check("... only lost in this version of Discord: not said of Linux", s.notices, ["Dots can't do anything here. The Plugins page says why. You chose it, so it starts by itself once Cinder can do it."]);
// Windows: what the installs say makes words only (host_test.mjs has the page's). Nobody is told that a plugin can't do anything.
s = await session(undefined, { platform: "windows", states: { ...states, "text.typing": "missing" } });
s.ready();
check("on Windows the same plugin keeps its switch, and there is no notice", ["off" in s.page.Dots, "unusable" in s.page.Dots, s.notices], [false, false, []]);
// Where there is no notice bar: what goes on for months must not come as a notification at every start.
fresh({ "Unused.enabled": "false" });
s = await session(undefined, { bar: false, useNative: "always", states: { ...states, "notice": "no" } });
s.ready();
check("no bar: a notification, told with it", [s.notifications.length, saved.get("Cinder.absentTold")], [1, '["Dots"]']);
s = await session(undefined, { bar: false, useNative: "always", states: { ...states, "notice": "no" } });
s.ready();
check("... and not again", s.notifications, []);
// The bar turned out to be one that Cinder can't use, after the notice was in it (core/notice.cpp give_up).
fresh({ "Unused.enabled": "false" });
s = await session(undefined, { useNative: "always", states: { ...states, "notice": "yes" } });
s.ready();
const inBar = [s.notices.length, s.notifications.length, saved.get("Cinder.absentTold")];
globalThis.__native.noticeShow = () => false;
s.C.noticeEvent(s.ids[0], "off");
check("the bar went off: a notification instead, told with it", [inBar, s.notifications.length, saved.get("Cinder.absentTold")], [[1, 0, undefined], 1, '["Dots"]']);
fresh();
s = await session({ plugins: { Pins: "" } }, { useNative: "always" });
s.ready();
globalThis.__native.noticeShow = () => false;
s.C.noticeEvent(s.ids[0], "off");
check("... but what a new Cinder brings back is said until it is clicked", [s.notifications.length, saved.get("Cinder.offTold")], [1, undefined]);
{
    const { absentText } = await bundle("cinder/offNotice");
    check("several, one of them protects something", absentText([{ name: "A", protects: "", yet: true }, { name: "B", protects: "file names", yet: true }]),
        "A and B can't do anything on Linux yet. The Plugins page says why. You chose them, so they start by themselves once Cinder can do it. Not protected until then: file names (B).");
}

for (const off of ["x", [], { plugins: "x", features: ["y"] }, { plugins: { Pins: 1 } }, null]) {
    fresh();
    s = await session(off);
    check(`a list of the wrong shape changes nothing: ${JSON.stringify(off)}`, s.started.toSorted(), ["Fine", "NoTrack", "Pins", "Quiet"]);
}

{
    const { offText } = await bundle("cinder/offNotice");
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `P${i}`, protects: i === 6 ? "file names" : "" }));
    check("many: shortened, but what isn't protected is always named", offText(many),
        "This version of Discord broke P0, P1, P2, P3 and 3 more plugins, so they are off for now and come back by themselves. Not protected until then: file names (P6).");
    check("a user plugin's name can't push the rest away", offText([{ name: `A\u202e${"\u200b".repeat(9)}${"\u0301".repeat(50)}${"x".repeat(500)}`, protects: "" }]),
        `This version of Discord broke A${"\u0301".repeat(3)}${"x".repeat(56)}..., so it is off for now and comes back by itself.`);
    const { shownName, protects } = globalThis.__cinder;
    const accents = [...shownName(`A${"\u0301\u200d".repeat(50)}b`)].filter(c => c === "\u0301");
    check("... nor can accents with joiners between them", accents.length, 3);
    const burmese = "\u1019\u103c\u103d\u103e\u1031\u1037 \u1000\u103b\u103d\u1014\u103a";
    check("... Burmese keeps all its signs", shownName(burmese), burmese);
    check("... but it is no tower either", shownName(`\u1019${"\u102d".repeat(57)}`), `\u1019${"\u102d".repeat(8)}`);
    check("... nor with accents between them", shownName(`\u1019${"\u102d\u0301".repeat(50)}\u1000\u102d`), `\u1019${"\u102d\u0301".repeat(3)}\u102d\u102d\u1000\u102d`);
    await bundle({ ts: `
        import definePlugin from "@utils/types";
        definePlugin({ name: "Known", description: "d", authors: [], protects: ["file names", "message text", "typing", "tracking", "activities"] });
        definePlugin({ name: "Endless", description: "d", authors: [], protects: Array(1000).fill("typing") });
    ` });
    check("a long list of what a plugin protects is cut", protects("Endless"), `${Array(5).fill("that you are typing").join(", ")} and 995 more`);
    check("... one with everything Cinder knows isn't", protects("Known"), "file names, message text, that you are typing, your activity from Discord's analytics, what you play or listen to");
    check("... an ordinary one stays", ["ShowMe #1", "\u5f20\u4f1f", "\u{1f469}\u200d\u{1f4bb} 1\ufe0f\u20e3", "\u2800"].map(shownName), ["ShowMe #1", "\u5f20\u4f1f", "\u{1f469}\u200d\u{1f4bb} 1\ufe0f\u20e3", "?"]);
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
