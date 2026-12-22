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
    bootCinder({ now: () => 1000, pluginEnabled: () => true, hostInfo: () => info && JSON.stringify(info), ...native }, { allowErrors: /^menu item:/ });
    const ui = await bundle("cinder/ui");
    return { C: globalThis.__cinder, ui };
}
// The answer of the desktop core, from its source (core/js.cpp n_host_info).
const answer = /n_host_info\(JSContext[\s\S]*?std::string s = (.*);/.exec(fs.readFileSync(new URL("../core/js.cpp", import.meta.url), "utf8"))[1];
const DESKTOP = platform => JSON.parse(new Function("platform", "arch", `return ${answer.replaceAll("std::string", "String")}`)(platform, "x64"));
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
        message(children) { children[2].props.children.splice(1, 0, ...items(C, did)); children.push(...extra()); children[3].props.children.pop(); },
        "guild-context"(children) { children.push(...items(C, did), ...extra()); },
    } });
    C.sync();
    return { C, did, message: C.messageMenu("Demo", JSON.stringify({ id: "1", channel_id: "2", content: "x" })), guild: C.navMenu("guild-context", "3") };
}

const MESSAGE = `{"hide":["report"],"add":[{"id":"plain","label":"Plain","icon":"At","danger":false,"disabled":false,"after":"copy-text"},{"id":"sw","label":"More: Switch","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"leaf","label":"More: Deeper: Leaf","icon":"","danger":false,"disabled":true,"after":"copy-text"},{"id":"ra","label":"A","icon":"","danger":true,"disabled":false,"after":"copy-text"},{"id":"info","label":"5 members","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"vol","label":"Volume: 50","icon":"","danger":false,"disabled":true,"after":"copy-text"},{"id":"vol|-","label":"Lower to 40","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"vol|+","label":"Raise to 60","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"own","label":"Own icon","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"component","label":"Component","icon":"","danger":false,"disabled":false,"after":"copy-text"},{"id":"an-id-longer-than-phoen","label":"an-id-longer-than-phoenix-keeps","icon":"","danger":false,"disabled":false,"after":"copy-text"}]}`;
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
