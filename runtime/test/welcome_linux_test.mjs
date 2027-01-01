// The first welcome on Linux (js/cinder/welcome.js): the settings of Vencord, Vesktop or Equibop, or else some plugins to
// start with. Nothing is read before a click, nothing is changed before a yes, and other systems keep the plain welcome.
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const VENCORD = JSON.stringify({ plugins: { MemberCount: { enabled: true, toolTip: false }, JumpToTop: { enabled: false }, SomethingElse: { enabled: true } }, themes: ["x.css"] });
let clock = 1000;
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(setImmediate); };

// found: what the native side says is here (null: it never answers); files: what their files hold.
async function session({ platform = "linux", found = "", files = {}, saves = true, opens = true, settings = new Map(), slow = null, lacks = [], works = null } = {}) {
    const slots = new Map(), dialogs = [], closed = [], toasts = [], asked = [], links = [], kinds = [];
    const held = [];   // the answers that wait (slow: which question), until release()
    const answer = (id, text, what) => { if (what && what === slow) { held.push([id, text]); return true; } setImmediate(() => C.settingsDone(id, text)); return true; };
    const C = bootCinder({
        now: () => clock,
        hostInfo: () => JSON.stringify({ contract: 1, platform, client: "phoenix", arch: "x64" }),
        settingGet: (p, k) => settings.get(p + "." + k),
        settingSet: (p, k, v) => { if (saves) settings.set(p + "." + k, v); return saves; },
        pluginEnabled: (p, d) => settings.has(p + ".enabled") ? settings.get(p + ".enabled") === "true" : d,
        modalOpen: key => { dialogs.push(key); queueMicrotask(() => C.modalDrawn(key)); return true; },
        modalClose: key => { closed.push(key); C.modalClosed(key); },
        uiSet: (slot, json) => slots.set(slot, json),
        toast: (text, kind) => { toasts.push(text); kinds.push(kind); return true; },
        openUrl: url => links.push(url),
        otherSettings: id => { asked.push("look"); return found === null ? true : answer(id, found); },
        otherSettingsRead: (id, app) => { asked.push("read " + app); return answer(id, files[app] ?? "", "read"); },
        settingsOpen: (id, page) => { asked.push("open " + page); return answer(id, opens ? "1" : ""); },
        settingsBackup: id => answer(id, "/data/cinder-settings-before-import-1.json", "backup"),
        settingsFlush: id => answer(id, "1"),
    });
    const { definePlugin, W } = await bundle({ ts: `import definePlugin from "@utils/types"; import { definePluginSettings } from "@api/Settings"; import { OptionType } from "@utils/types";
        import * as W from "cinder/welcome";
        const plugin = (name, more = {}) => definePlugin({ name, description: name, authors: [], start() {}, ...more });
        plugin("ReadAllNotificationsButton"); plugin("ServerListIndicators"); plugin("SilentMessageToggle"); plugin("NoReplyMention"); plugin("JumpToTop");
        plugin("MemberCount", { settings: definePluginSettings({ toolTip: { type: OptionType.BOOLEAN, description: "", default: true } }) });
        export { definePlugin, W };` }, { imports: BOOT_IMPORTS });
    void definePlugin;
    const release = async () => { for (const [id, text] of held.splice(0)) C.settingsDone(id, text); await flush(); };
    // On Cinder's page: a file that waits there for a yes
    const onPage = () => text(JSON.parse(slots.get("import:vencord") || "null"));
    const outside = async () => { C.modalClosed("cinder-welcome"); await flush(); };   // (a click beside the window)
    if (lacks.length) { const usable = C.host.usable; C.host.usable = p => !lacks.includes(p.name) && usable(p); }
    if (works) C.host.works = feature => works.includes(feature);
    const tree = () => JSON.parse(slots.get("modal:cinder-welcome") || "null");
    const pass = async ms => { for (const end = clock + ms; clock < end;) { clock += 50; C.tick(); await new Promise(setImmediate); } };
    const ready = () => C.flux("READY", JSON.stringify({ d: { user: { id: "100000000000000001", username: "alice" } } }));
    const click = async label => {
        const button = nodes(tree()).find(x => x.click && text(x).trim() === label);
        ok("button: " + label, !!button, text(tree()));
        if (button) { C.uiClick(button.click, 0); await flush(); }
    };
    // The switch in the row that starts with this title
    const toggle = async title => {
        const row = nodes(tree()).find(x => x.dir === "row" && (x.c ?? []).length === 2 && text(x.c[0]).trim() === title);
        const s = row && nodes(row.c[1]).find(x => x.click);
        ok("switch: " + title, !!s);
        if (s) { C.uiClick(s.click, 0); await flush(); }
    };
    return { release, onPage, outside, kinds, C, W, settings, dialogs, closed, toasts, asked, links, tree, pass, ready, click, toggle, words: () => text(tree()) };
}
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join(" ").replace(/\s+/g, " ");

// ---- nobody else's settings are here
let s = await session();
check("nothing is looked for before Discord is connected", s.asked, []);
s.ready();
await flush();
check("one look, one window", [s.asked, s.dialogs], [["look"], ["cinder-welcome"]]);
ok("the risk is said, before what could push it out of the window", /against Discord's Terms of Service and can put your account at risk.*Some plugins to start with/.test(s.words()), s.words());
ok("where the plugins are", s.words().includes("User Settings → Cinder Settings → Plugins"));
ok("Linux lacks some plugins", s.words().includes("Some don't work on Linux yet"));
ok("no import is offered", !s.words().includes("Bring your settings"));
for (const [name] of s.W.STARTERS) ok("offered: " + name, s.words().includes(name));
check("all of them are off, and showing them changes nothing", [...s.settings], []);
await s.toggle("MemberCount");
check("a switch turns only its plugin on", [...s.settings], [["MemberCount.enabled", "true"]]);
await s.toggle("MemberCount");
check("... and off again", [...s.settings], [["MemberCount.enabled", "false"]]);
await s.click("Open Plugins");
check("the Plugins page opens, and the welcome is seen", [s.asked, s.closed, s.settings.get("Cinder.welcomeSeen"), s.toasts], [["look", "open 1"], ["cinder-welcome"], "true", []]);
s = await session({ settings: s.settings });
s.ready();
await flush();
check("not again, and nothing is looked for", [s.asked, s.dialogs], [[], []]);

s = await session({ opens: false, saves: false });
s.ready();
await flush();
await s.toggle("NoReplyMention");
check("a switch that can't be saved says so, as a failure", [s.toasts, s.kinds], [["That could not be saved."], [2]]);
await s.click("Open Plugins");
check("a Discord that doesn't open the page: where it is", s.toasts.slice(1), ["Your plugins are in User Settings → Cinder Settings → Plugins."]);

// ---- settings of others
s = await session({ found: "Vesktop\nVencord\n", files: { Vesktop: VENCORD } });
s.ready();
await flush();
check("found, and not read", s.asked, ["look"]);
ok("both are named", s.words().includes("Bring your settings from Vesktop or Vencord"), s.words());
ok("not the list for people who are new", !s.words().includes("Some plugins to start with"));
await s.click("Look at Vesktop's settings");
check("read after the click, that one only", s.asked, ["look", "read Vesktop"]);
ok("the list of what would change", s.words().includes("What this file would change") && s.words().includes("Switch on (1)") && s.words().includes("SomethingElse"), s.words());
check("nothing is changed by looking", [...s.settings], []);
ok("only yes and no: nothing else that looks like a yes", !/Got it|Open Plugins|Read the guide/.test(s.words()) && s.words().trim().endsWith("Cancel Import these settings"), s.words());
await s.click("Cancel");
check("no: nothing is changed", [...s.settings], []);
ok("... and back to the start, with both: a no isn't for ever", s.words().includes("Bring your settings from Vesktop or Vencord") && !s.words().includes("What this file"), s.words());
await s.click("Look at Vencord's settings");
ok("one that can't be read says so", s.words().includes("The settings of Vencord could not be read. Nothing was changed."), s.words());
await s.click("Close");
ok("... and isn't offered again, the other one is", s.words().includes("Bring your settings from Vesktop") && !s.words().includes("Vencord's settings"), s.words());
await s.click("Look at Vesktop's settings");
await s.click("Import these settings");
await s.click("Close");
ok("imported: then the plugins to start with", s.words().includes("Some plugins to start with") && !s.words().includes("Bring your settings"), s.words());

s = await session({ found: "Vesktop\n", files: { Vesktop: JSON.stringify({ plugins: { MemberCount: { enabled: false } } }) } });
s.ready();
await flush();
await s.click("Look at Vesktop's settings");
await s.click("Close");
ok("a file with nothing to change: the plugins to start with", s.words().includes("Some plugins to start with") && !s.words().includes("Bring your settings"), s.words());

s = await session({ found: "Equibop\n", files: { Equibop: VENCORD } });
s.ready();
await flush();
await s.click("Look at Equibop's settings");
await s.click("Import these settings");
await flush();
check("yes: exactly what was shown", [...s.settings].sort(), [["MemberCount.enabled", "true"], ["MemberCount.toolTip", "false"]]);
ok("it says so", s.words().includes("Restart Discord so that every plugin uses them"), s.words());
await s.click("Got it");
check("closed and seen", [s.closed, s.settings.get("Cinder.welcomeSeen")], [["cinder-welcome"], "true"]);

// The window is closed while it works: a yes stays a yes, and a no stays a no
for (const saves of [true, false]) {
    s = await session({ found: "Vesktop\n", files: { Vesktop: VENCORD }, slow: "backup", saves });
    s.ready();
    await flush();
    await s.click("Look at Vesktop's settings");
    await s.click("Import these settings");
    ok("the copy is being made", s.words().includes("Importing...") && !s.settings.size, s.words());
    await s.outside();
    await s.release();
    check(`closed while it imports, ${saves ? "all of it is set" : "it can't be saved"}`, [[...s.settings].map(([k]) => k).sort(), s.toasts, s.kinds], saves
        ? [["MemberCount.enabled", "MemberCount.toolTip"], ["Vesktop settings imported. Restart Discord to use them all."], [1]] : [[], ["Could not save imported settings."], [2]]);
}
s = await session({ found: "Vesktop\n", files: { Vesktop: VENCORD }, slow: "read" });
s.C.previewVencordImport(JSON.stringify({ settings: { plugins: { JumpToTop: { enabled: true } } } }), "file", "");
s.ready();
await flush();
ok("a file from Cinder's folder waits on Cinder's page", s.onPage().includes("JumpToTop"), s.onPage());
await s.click("Look at Vesktop's settings");
await s.outside();
await s.release();
check("closed while it reads: nothing is changed", [...s.settings], []);
ok("... and the file on Cinder's page still waits", s.onPage().includes("Switch on (1)") && s.onPage().includes("JumpToTop"), s.onPage());

s = await session({ found: "Vesktop\n", files: { Vesktop: VENCORD }, lacks: ["MemberCount"] });
s.C.previewVencordImport(JSON.stringify({ settings: { plugins: { JumpToTop: { enabled: true } } } }), "file", "");
s.ready();
await flush();
await s.click("Look at Vesktop's settings");
ok("a plugin that can't work here is named", s.words().includes("This one does nothing here yet: MemberCount"), s.words());
await s.click("Cancel");
await s.click("Got it");
ok("after a look and a no, that file still waits too", s.onPage().includes("JumpToTop"), s.onPage());

s = await session({ found: "Vencord\n", files: { Vencord: "[1, 2]" } });
s.ready();
await flush();
await s.click("Look at Vencord's settings");
ok("a file that is something else", s.words().includes("Cinder can't use the settings file of Vencord. Nothing was changed.") && s.words().includes("Got it"), s.words());

// ---- a disk that takes its time
s = await session({ found: null });
s.ready();
await flush();
check("no window while the look lasts", s.dialogs, []);
await s.pass(2100);
check("... for two seconds at most", s.dialogs, ["cinder-welcome"]);
ok("... then with the plugins", s.words().includes("Some plugins to start with"));

// ---- every plugin offered is one that docs/linux-plugins.md calls complete, sends nothing and starts off
const docs = fs.readFileSync(path.join(R, "../docs/linux-plugins.md"), "utf8"), doc = docs.split("## Have all they need")[1] ?? "";
// (MemberCount is in the menu of a message where it has no place above the member list: that may be all it lacks)
const INSTEAD = { MemberCount: "| MemberCount | Elements above the member list |" };
check("there are five", s.W.STARTERS.length, 5);
for (const [name, does] of s.W.STARTERS) {
    ok(name + " has all it needs on Linux", new RegExp(`\\b${name}\\b`).test(doc) || !!INSTEAD[name] && docs.includes(INSTEAD[name]));
    const folder = fs.readdirSync(path.join(R, "plugins")).find(d => d.toLowerCase() === name.toLowerCase());
    const source = fs.readFileSync(path.join(R, "plugins", folder, "index.tsx"), "utf8");
    ok(name + " sends nothing to anybody", /privacy: \[\s*\]/.test(source));
    const menu = /^    contextMenus: /m.test(source), button = /^    chatBarButton: |addServerListElement\(/m.test(source), silent = /^    onBeforeMessageSend\(/m.test(source);
    ok(name + " is in a menu, shows something, or only changes what is sent", menu !== (button || silent), [menu, button, silent].join());
    ok(name + ": the words say if it is only in a menu, and promise no button that isn't there", does.startsWith("Right-click a ") === menu && (button || !/button/i.test(does)) && (menu || !/menu|click/i.test(does)), does);
    ok(name + " opens no channel or message: another Discord may have the links for that", !/jumpToMessage|transitionTo|navigate/i.test(source));
}

// ---- a plugin that has its place on this Discord is described by that
s = await session({ works: ["slot.memberList"] });
s.ready();
await flush();
ok("MemberCount above the member list is not looked for in a menu", s.words().includes("above its member list") && !s.words().includes("for its member count"), s.words());

// ---- other systems
for (const platform of ["windows", "macos"]) {
    s = await session({ platform, found: "Vencord\n", files: { Vencord: VENCORD } });
    s.ready();
    check(platform + ": the plain welcome at once, and no look", [s.asked, s.dialogs], [[], ["cinder-welcome"]]);
    ok(platform + ": as it was", s.words().includes("Use the switches to turn plugins on or off.") && !s.words().includes("Open Plugins"), s.words());
}
done();
