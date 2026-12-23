// What hosts get of plugins' menus and elements. A desktop core gets exactly what it got before phones:
// the expected texts below were written down from cinder.js and cinder/ui.js before they knew any others.
// A host that draws them itself (a phone: hostInfo lists its features, hostFull() in cinder.js) is also told about submenus,
// switches, icons that plugins draw, and pictures.
import fs from "node:fs";
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const marks = { iconMarker: (path, svg) => path || svg ? `<${path || "svg"}>` : "", imageMarker: url => `<${url}>` };
// info: what hostInfo answers; undefined: a core without the function.
async function start(info, native = marks) {
    // Without hostInfo in it, fakeNative has every function of the core (js.cpp), so nothing is missing.
    bootCinder({ now: () => 1000, pluginEnabled: () => true, hostInfo: () => info && JSON.stringify(info), ...native }, { allowErrors: /^menu item:|^Odd context menu:/ });
    const ui = await bundle("cinder/ui");
    return { C: globalThis.__cinder, ui };
}
// The answer of the desktop core, from its source (core/js.cpp n_host_info).
// Without "off" (what this version of Discord broke), which it only puts in before the last brace when there is something.
const [, answer, end] = /n_host_info\(JSContext[\s\S]*?std::string s = (.*);[\s\S]*?\n    s \+= ("\}");/.exec(fs.readFileSync(new URL("../core/js.cpp", import.meta.url), "utf8"));
const DESKTOP = platform => JSON.parse(new Function("platform", "arch", `return ${answer.replaceAll("std::string", "String")} + ${end}`)(platform, "x64"));
const CORES = [["an old core without an answer", undefined], ...["windows", "macos", "linux"].map(p => [`the ${p} core`, DESKTOP(p)])];
const PHONE = { contract: 1, platform: "ios", features: { "menu.message": "yes" } };

// Every kind of item, for both menus.
const items = (C, did) => {
    const h = C.h, svg = h("svg", { viewBox: "0 0 24 24" }, h("path", { fill: "red", d: "M0 0h24v24z" }));
    return [
        h("MenuItem", { id: "plain", label: "Plain", icon: "At", action: () => did.push("plain") }),
        h("MenuItem", { id: "sub", label: "More", icon: "Eye" },
            h("MenuCheckboxItem", { id: "sw", label: "Switch", checked: true, action: () => did.push("sw") }),
            h("MenuItem", { id: "deep", label: "Deeper", disabled: true }, h("MenuItem", { id: "leaf", label: "Leaf", action() { } }))),
        h("MenuSeparator", {}),
        h("MenuGroup", {}, h("MenuRadioItem", { id: "ra", label: "A", checked: false, color: "danger", action() { } }), null, [h("MenuItem", { id: "info", label: "5 members" })]),
        h("MenuControlItem", { id: "vol", label: "Volume", control: () => h("MenuSliderControl", { minValue: 0, maxValue: 100, value: 50, onChange: v => did.push(v) }) }),
        h("MenuItem", { id: "own", label: "Own icon", icon: svg, action() { } }),
        h("MenuItem", { id: "component", label: "Component", icon: p => h("g", null, h("svg", { width: p.width, viewBox: "0 0 24 24" })), action() { } }),
        h("MenuItem", { id: "an-id-longer-than-phoenix-keeps", action() { } }),
    ];
};
const BROKEN = { type: "MenuItem", props: { id: "broken", get label() { throw Error("no label"); } } };
async function menus(info, extra = () => []) {
    const { C } = await start(info), did = [];
    C.definePlugin({ name: "Demo", description: "", authors: [], start() { }, contextMenus: {
        message(children) { children[2].props.children.splice(1, 0, ...items(C, did)); children.push(...extra()); const { children: last } = children[3].props; last.splice(last.findIndex(c => c.props.id === "delete"), 1); },
        "guild-context"(children) { children.push(...items(C, did), ...extra()); },
    } });
    C.sync();
    return { C, did, message: C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" })), guild: C.navMenu("guild-context", "3") };
}

const MESSAGE = `{"hide":["delete"],"add":[{"id":"plain","label":"Plain","icon":"At","danger":false,"disabled":false,"after":"copy-text"},{"id":"sw","label":"More: Switch","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"leaf","label":"More: Deeper: Leaf","icon":"","danger":false,"disabled":true,"after":"copy-text"},{"id":"ra","label":"A","icon":"","danger":true,"disabled":false,"after":"copy-text"},{"id":"info","label":"5 members","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"vol","label":"Volume: 50","icon":"","danger":false,"disabled":true,"after":"copy-text"},{"id":"vol|-","label":"Lower to 40","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"vol|+","label":"Raise to 60","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"own","label":"Own icon","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"component","label":"Component","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"an-id-longer-than-phoen","label":"an-id-longer-than-phoenix-keeps","icon":"","danger":false,"disabled":false,"after":"copy-text"}]}`;
const GUILD = `[{"plugin":"Demo","id":"plain","label":"Plain","icon":"At","danger":false,"disabled":false},{"plugin":"Demo","id":"sw","label":"More: Switch","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"leaf","label":"More: Deeper: Leaf","icon":"","danger":false,"disabled":true},{"plugin":"Demo","id":"ra","label":"A","icon":"","danger":true,"disabled":false},{"plugin":"Demo","id":"info","label":"5 members","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"vol","label":"Volume: 50","icon":"","danger":false,"disabled":true},{"plugin":"Demo","id":"vol|-","label":"Lower to 40","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"vol|+","label":"Raise to 60","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"own","label":"Own icon","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"component","label":"Component","icon":"","danger":false,"disabled":false},{"plugin":"Demo","id":"an-id-longer-than-phoenix-keeps","label":"an-id-longer-than-phoenix-keeps","icon":"","danger":false,"disabled":false}]`;
for (const [name, info] of CORES) {
    const { C, did, message, guild } = await menus(info);
    ok(`${name}: it doesn't count as a phone`, C.host.has("menu.message") && !C.host.full());
    check(`${name}: the message menu, letter for letter`, message, MESSAGE);
    check(`${name}: a server's menu, letter for letter`, guild, GUILD);
    C.menuAction("Demo", "sw");
    C.menuAction("Demo", "guild-context|vol|+");
    C.menuAction("Demo", "guild-context|leaf");
    check(`${name}: taps run, not on a disabled item`, did, ["sw", 60]);
    const broken = await menus(info, () => [BROKEN]);
    check(`${name}: an item that can't be read is left out, and nothing else`, [broken.message, broken.guild], [MESSAGE, GUILD]);
}
{
    const { message, guild } = await menus(PHONE);
    const add = JSON.parse(message).add, by = Object.fromEntries(add.map(i => [i.id, i]));
    const old = ({ text, path, svg, type, checked, plain, ...rest }) => rest;
    check("a phone: the same, and more", [JSON.stringify({ hide: JSON.parse(message).hide, add: add.map(old) }), JSON.stringify(JSON.parse(guild).map(old))], [MESSAGE, GUILD]);
    check("submenus", [by.sw.text, by.sw.path, by.leaf.path.map(p => [p.label, p.disabled])], ["Switch", [{ id: "sub", label: "More", icon: "Eye", disabled: false }], [["More", false], ["Deeper", true]]]);
    check("switches, choices, and what a tap does nothing on", [by.sw, by.ra, by.info, by.plain].map(i => [i.type, i.checked, i.plain]), [["check", true, undefined], ["radio", false, undefined], [undefined, undefined, true], [undefined, undefined, undefined]]);
    check("icons a plugin draws, from an element and a component", [by.own.svg, by.component.svg, by.plain.svg],
        ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" d="M0 0h24v24z"></path></svg>', '<svg xmlns="http://www.w3.org/2000/svg" width="24" viewBox="0 0 24 24"></svg>', undefined]);
}

// ---- the message menu of all plugins, in one call ----
{
    const { C } = await start(undefined), odd = Object.create(null);   // (an id that can't be made a text)
    for (const [name, id] of [["First", "first"], ["Odd", odd], ["Last", "last"]])
        C.definePlugin({ name, description: "", authors: [], start() { }, contextMenus: { message(children) { children.push(C.h("MenuItem", { id, label: name })); } } });
    C.sync();
    const made = () => JSON.parse(C.messageMenus(JSON.stringify({ id: "1", channel_id: "2", content: "x" }))).add.map(i => [i.plugin, i.id]);
    check("a plugin whose items can't be read only loses its own", made(), [["First", "first"], ["Last", "last"]]);
}

// ---- hiding Discord's own rows ----
for (const [name, info] of [...CORES, ["a phone", PHONE]]) {
    const { C } = await start(info);
    let patch;
    C.definePlugin({ name: "Demo", description: "", authors: [], start() { }, contextMenus: { message: c => patch(c) } });
    C.sync();
    const hidden = change => {
        patch = change;
        return JSON.parse(C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" }))).hide;
    };
    let all;
    const none = hidden(c => { all = c.flatMap(g => g.props.children.map(i => i.props.id)); });
    check(`${name}: nothing is hidden by itself`, none, []);
    check(`${name}: a plugin that takes out everything doesn't get Report and Copy ID`, hidden(c => { c.length = 0; }), all.filter(id => !["report", "copy-id"].includes(id)));
    check(`${name}: nor one that takes out only those`, hidden(c => { for (const g of c) g.props.children = g.props.children.filter(i => !["report", "copy-id", "reply"].includes(i.props.id)); }), ["reply"]);
    check(`${name}: a row nobody knows is never hidden`, hidden(c => { c.push(C.h("MenuItem", { id: "new-row" })); c.pop(); }), []);
    if (info === PHONE) check("rows about safety and blocked users, should there be any", ["block", "unblock", "blocked-users", "ignore-user", "report-spam", "safety-tools", "copy-id", "edit", "mark-unread", "apps"].filter(C.mayHideRow), ["edit", "mark-unread", "apps"]);
}

// ---- what the drawing of an entry starts ends with it, and the rest with the plugin ----
for (const kind of ["message", "server", "custom"]) {
    let clock = 1000, on = true;
    const { C } = await start(PHONE, { ...marks, now: () => clock, pluginEnabled: () => on, contextMenuOpen: () => true });
    const h = C.h, owners = [], fired = [], every = name => { owners.push(C.currentOwner()); setInterval(() => fired.push(name), 100); setTimeout(() => fired.push(`${name} once`), 100); };
    const Label = () => { every("label"); return "Drawn label"; };
    const entries = () => [
        h("MenuItem", { id: "a", label: { type: Label, props: {} }, icon: () => { every("icon"); return h("svg", { viewBox: "0 0 1 1" }); }, action: () => fired.push("action") }),
        h("MenuItem", { id: "s", label: { type: Label, props: {} } }, h("MenuItem", { id: "b", label: "B", icon: { type: () => { every("element"); return h("svg", {}); }, props: {} }, action() { } })),
    ];
    let started = 0;
    const patch = children => { setInterval(() => started++, 100); children.push(...entries()); };
    C.definePlugin({ name: "Demo", description: "", authors: [], start() { }, contextMenus: { message: patch, "guild-context": patch } });
    C.sync();
    let navId;
    if (kind === "custom") { C.runAs("Demo", () => C.openContextMenu(null, () => { setInterval(() => started++, 100); return h("Menu", {}, ...entries()); })); navId = "cinder-open:0"; }
    const build = () => kind === "message" ? JSON.parse(C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" }))).add
        : JSON.parse(C.navMenu(navId ?? "guild-context", "3"));
    const tap = () => C.menuAction(kind === "custom" ? "Cinder" : "Demo", kind === "message" ? "a" : `${navId ?? "guild-context"}|a`);
    const later = () => { for (let i = 0; i < 3; i++) { clock += 110; C.tick(); } };

    const items = build();
    check(`${kind} menu: labels and icons are drawn`, items.map(i => [i.text, !!i.svg]), [["Drawn label", true], ["B", true]]);
    check(`${kind} menu: as the plugin's code`, [...new Set(owners)], ["Demo"]);
    later();
    check(`${kind} menu: no timer of a label or icon runs on, with the plugin still on`, fired, []);
    ok(`${kind} menu: what the plugin starts besides drawing goes on, as on desktop`, started > 0);
    tap();
    check(`${kind} menu: a tap runs`, fired, ["action"]);

    build();
    on = false;
    C.sync();
    fired.length = started = 0;
    later();
    tap();
    check(`${kind} menu: switched off, nothing runs any more, not even a tap`, [fired, started], [[], 0]);
    ok(`${kind} menu: and it has no entries`, kind === "message" ? C.messageMenu("Demo", "{\"id\":\"1\",\"content\":\"\"}") === null : !build().length);
}
// ---- a menu that stays open while its plugin is switched off and on ----
for (const info of [PHONE, DESKTOP("windows")]) for (const kind of ["message", "server", "custom"]) {
    let on = true, run = 0;
    const opened = [], ran = [], name = `${kind} menu, ${info.platform}`;
    const { C } = await start(info, { ...marks, pluginEnabled: () => on, contextMenuOpen: id => { opened.push(id); return true; } });
    // Each start has entries of its own: what is made in the first start says 1, also when it is tapped later.
    const entries = () => { const mine = run; return [C.h("MenuItem", { id: "a", label: `Start ${mine}`, action: () => ran.push(mine) }), ...(mine === 1 ? [C.h("MenuItem", { id: "first", label: "Only in the first", action: () => ran.push("first") })] : [])]; };
    const patch = children => { children.push(...entries()); };
    C.definePlugin({ name: "Demo", description: "", authors: [], start() { run++; }, contextMenus: { message: patch, "guild-context": patch } });
    C.definePlugin({ name: "Other", description: "", authors: [], required: true, contextMenus: { message: c => { c.push(C.h("MenuItem", { id: "o", label: "Other", action: () => ran.push("other") })); } } });
    C.sync();
    const open = () => { if (kind === "custom") C.runAs("Demo", () => C.openContextMenu(null, () => C.h("Menu", {}, ...entries()))); };
    const build = () => (kind === "message" ? JSON.parse(C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" }))).add
        : JSON.parse(C.navMenu(opened.at(-1) ?? "guild-context", "3"))).map(i => i.label);
    const tap = (id, at = opened.at(-1)) => { C.menuAction(kind === "custom" ? "Cinder" : "Demo", kind === "message" ? id : `${at ?? "guild-context"}|${id}`); return ran.splice(0); };
    const again = () => { on = false; C.sync(); on = true; C.sync(); };

    open();
    const old = opened.at(-1);
    check(`${name}: a tap in the start that made it`, [build(), tap("a"), tap("first")], [["Start 1", "Only in the first"], [1], ["first"]]);
    C.messageMenu("Other", JSON.stringify({ id: "1", channel_id: "2", content: "x" }));
    again();
    check(`${name}: still open after off and on: a tap does nothing`, [tap("a"), tap("first")], [[], []]);
    C.menuAction("Other", "o");
    check(`${name}: another plugin's entry still runs`, ran.splice(0), ["other"]);
    if (kind === "custom") check(`${name}: drawn once more, it is empty`, build(), []);
    open();
    check(`${name}: the next one is the new start's`, [build(), tap("a"), tap("first")], [["Start 2"], [2], []]);
    check(`${name}: and only that`, tap("a", old), kind === "custom" ? [] : [2]);
    again(); again();
    check(`${name}: also after several`, tap("a"), []);
    if (kind === "custom") {
        on = false;
        C.sync();
        open();
        check(`${name}: opened by code of a plugin that is off: empty, and a tap does nothing`, [build(), tap("a")], [[], []]);
    }
}
{
    // On a desktop core nothing of this is drawn: a label that is an element never was.
    const { C } = await start(DESKTOP("windows"));
    let drawn = 0;
    C.definePlugin({ name: "Demo", description: "", authors: [], start() { }, contextMenus: { message(c) { c.push(C.h("MenuItem", { id: "a", label: { type: () => { drawn++; return "x"; }, props: {} }, icon: () => { drawn++; return C.h("svg", {}); } })); } } });
    C.sync();
    C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" }));
    check("a desktop core draws no icon or label of a menu", drawn, 0);
}

{   // ---- hidesMenuItems: the rows a plugin says it hides ----
    const odd = { get hidesMenuItems() { throw Error("no"); } };
    for (const [name, info, shows] of [["a phone", PHONE, true], ["a desktop core", DESKTOP("windows"), false]]) {
        const { C } = await start(info), define = (name, more) => C.definePlugin(Object.defineProperties({ name, description: "", authors: [], start() { } }, Object.getOwnPropertyDescriptors(more)));
        const ids = ["edit", "reply", "edit", "report", "copy-id", "no-such-row", 5];
        define("Hides", { hidesMenuItems: ids });
        define("Odd", odd);
        define("None", {});
        ids.push("delete");
        check(`${name}: known rows, each once, never one that must stay, as they were at first`, ["Hides", "Odd", "None", "nobody"].map(n => [...C.hidesRows(n)]), [["edit", "reply"], [], [], []]);
        check(`${name}: ${shows ? "in" : "not in"} what the settings get`, JSON.parse(C.describe()).filter(p => ["Hides", "Odd", "None"].includes(p.name)).map(p => p.hides ?? null), [shows ? ["edit", "reply"] : null, null, null]);
    }
}

// ---- elements: windows, settings, slots ----
const elements = h => h("div", { style: { padding: 4 } },
    h("span", {}, h("svg", { width: 16, height: 16, fill: "#ff0000", viewBox: "0 0 1 1" }), " after"),
    h("phoenix-icon", { name: "At", size: 20, "aria-label": "Mention" }), "text",
    h("img", { src: "https://example.com/a.png", width: 9, height: 3 }), h("img", { src: "file:///etc/passwd" }));
const TREE = `{"t":"div","dir":"col","st":{"p":[4,4,4,4]},"click":0,"c":[{"t":"text","s":"<svg> after","st":{}},{"t":"text","s":"<icons/At.svg>"},{"t":"text","s":"text"},{"t":"div","dir":"col","st":{"w":9,"h":3},"click":0,"c":[{"t":"text","s":"<https://example.com/a.png>","st":{"size":2}}]},{"t":"div","dir":"col","st":{"w":32,"h":32},"click":0,"c":[{"t":"text","s":"<file:///etc/passwd>","st":{"size":2}}]}]}`, UNMARKED = `{"t":"div","dir":"col","st":{"p":[4,4,4,4]},"click":0,"c":[{"t":"text","s":" after"},{"t":"text","s":"Mention"},{"t":"text","s":"text"},{"t":"div","dir":"col","st":{"w":9,"h":3},"click":0,"c":[]},{"t":"div","dir":"col","st":{"w":32,"h":32},"click":0,"c":[]}]}`;
for (const [name, info] of CORES) {
    const { C, ui } = await start(info);
    check(`${name}: elements with markers, letter for letter`, JSON.stringify(ui.describe(elements(C.h))), TREE);
    const none = await start(info, {});
    check(`${name}: and without markers`, JSON.stringify(none.ui.describe(elements(none.C.h))), UNMARKED);
}
{
    const { C, ui } = await start(PHONE);
    const tree = ui.describe(elements(C.h)), text = JSON.stringify(tree);
    ok("a phone: no markers", !text.includes("<https") && !text.includes("<svg>") && !text.includes("<icons"), text);
    check("icons and their labels", [tree.c[0].c, tree.c[1]], [[{ t: "text", s: "", icon: { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="#000" viewBox="0 0 1 1"></svg>', color: 0xff0000ff, size: 16 } }, { t: "text", s: " after" }],
        { t: "text", s: "Mention", icon: { name: "At", size: 20 } }]);
    check("pictures by address, only from the web", tree.c.slice(3).map(n => [n.img, n.c]), [["https://example.com/a.png", []], [undefined, []]]);
}
done();
