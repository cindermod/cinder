// Colours of plugins' elements and icons: `var(--name)` has the theme's colour (N.themeColor), what is on screen follows a
// change of theme, and where the theme can't be read everything has the colours it always had.
// Also: Cinder's own components can be read in a light theme, and every variable that Cinder and its plugins name is known.
import fs from "node:fs";
import path from "node:path";
import { BOOT_IMPORTS, R, bootCinder, bundle, check, done, ok } from "./harness.mjs";

const DARK = { "text-default": 0xf3f3f4ff, "text-muted": 0xabacb2ff, "chat-background": 0x323339ff };
const LIGHT = { "text-default": 0x2e2e34ff, "text-muted": 0x6c6d76ff, "chat-background": 0xffffffff };
const cpp = fs.readFileSync(path.join(R, "ui/themes.cpp"), "utf8");
const list = a => { const i = cpp.indexOf(a); return [...cpp.slice(i, cpp.indexOf("return m;", i)).matchAll(/\{"([a-z0-9-]+)", \{?"([a-z0-9-]+)"/g)].map(m => [m[1], m[2]]); };
const STANDS_FOR = new Map([...list("aliases() {"), ...list("web_names() {")]);   // Discord's other names -> Phoenix's
let theme = null, asked = [], draws = 0, now = 1000;
const slots = new Map(), icons = [];
const C = bootCinder({
    now: () => now, uiSet: (slot, json) => { slots.set(slot, json); draws++; },
    themeColor: name => { asked.push(name); return theme?.[name] ?? theme?.[STANDS_FOR.get(name)] ?? null; },
    iconMarker: (p, svg, rgba, size, tip, name) => { icons.push([rgba, name]); return `[${name}]`; },
});
const [{ addSlotRenderer }, { Button }, { Card }, { InlineCode }, { FormSwitch }, common, { ChatBarButton }] = await bundle(
    ["cinder/ui", "@components/Button", "@components/Card", "@components/CodeBlock", "@components/FormSwitch", "@webpack/common", "@api/ChatButtons"],
    { imports: BOOT_IMPORTS });
const settle = async () => { for (let i = 0; i < 5; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
const soon = async () => { for (let i = 0; i < 3; i++) { now += 20; C.tick(); await new Promise(r => setImmediate(r)); } };
const hex = n => n === undefined ? n : "#" + (n >>> 0).toString(16).padStart(8, "0");
const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];

let renders = 0;
addSlotRenderer("serverlist-above", () => (renders++, C.h("div", { style: { color: "var(--text-default)", background: "var(--chat-background)" } },
    C.h("span", { style: { color: "var(--nobody-has-this, #abcdef)" } }, "a"), C.h("span", { style: { color: "#123456" } }, "b"),
    C.h("span", { style: { color: "var(--nor-this, var(--text-muted))" } }, "c"), C.h("span", { style: { color: "var(--nor-this)" } }, "d"),
    C.h("svg", { viewBox: "0 0 1 1", width: 10, color: "var(--text-muted)" }, C.h("path", { d: "M0 0" })),
    C.h("svg", { viewBox: "0 0 1 1", width: 10, color: "#010203" }, C.h("path", { d: "M0 0" })),
    C.h("svg", { viewBox: "0 0 1 1", width: 10, color: "var(--nor-this, var(--text-muted))" }, C.h("path", { d: "M0 0" })))));
const seen = () => { const n = nodes(JSON.parse(slots.get("serverlist-above")));
    return [hex(n[0].st.color), hex(n[0].st.bg), ...["a", "b", "c", "d"].map(s => hex(n.find(x => x.s === s)?.st?.color))]; };
const change = async t => { theme = t; C.themeChanged(); await soon(); };

await settle();
check("no theme: the colours it always had", seen(), ["#dbdee1ff", undefined, "#abcdefff", "#123456ff", "#949ba4ff", undefined]);
check("an icon goes with its variable's name, and the colour for when there is no theme", icons.slice(0, 2), [[0x949ba4ff, "text-muted"], [0x010203ff, ""]]);
await change(DARK);
check("the theme's colours; a colour of the plugin's own stays", seen(), ["#f3f3f4ff", "#323339ff", "#abcdefff", "#123456ff", "#abacb2ff", undefined]);
icons.length = 0;
await change(LIGHT);
check("another theme: soon, with no input and no event", seen(), ["#2e2e34ff", "#ffffffff", "#abcdefff", "#123456ff", "#6c6d76ff", undefined]);
check("the icons stay the same ones: the native side changes their colour", icons.slice(0, 3), [[0x949ba4ff, "text-muted"], [0x010203ff, ""], [0x949ba4ff, "text-muted"]]);

asked = []; const [r, d] = [renders, draws];
await settle();
check("nothing changed: drawn once a second as before, no colour asked for again, nothing sent", [asked.length, draws - d, renders > r], [0, 0, true]);
await change({ ...LIGHT });
check("the same colours again: nothing sent", draws - d, 0);

// ---- texts without a colour
for (const slot of ["modal:x", "setting:x:y", "message:1"]) addSlotRenderer(slot, () => C.h("div", null, "plain"));
addSlotRenderer("modal:own", () => C.h("div", { style: { color: "#010203" } }, "plain"));
const plainText = () => ["modal:x", "setting:x:y", "message:1", "modal:own"].map(s => hex(JSON.parse(slots.get(s)).st.color));
await change(DARK);
check("in a window they have the theme's text colour, Discord gives none there", plainText(), ["#f3f3f4ff", "#f3f3f4ff", undefined, "#010203ff"]);
await change(LIGHT);
check("... of the theme on screen", plainText(), ["#2e2e34ff", "#2e2e34ff", undefined, "#010203ff"]);
await change(null);
check("... and nothing where the theme can't be read", plainText(), [undefined, undefined, undefined, "#010203ff"]);

// ---- Cinder's own components, in Phoenix's light and dark theme (the colours that they use, 2.0.101989)
const T = Object.fromEntries(`text-default 2e2e34ff f3f3f4ff|text-muted 6c6d76ff abacb2ff|text-subtle 595a63ff c5c6caff|text-strong 28282dff ffffffff|text-link 006dd4ff 76aff6ff
interactive-text-default 595a63ff c5c6caff|interactive-text-active 28282dff ffffffff|icon-muted 6c6d76ff abacb2ff|input-placeholder-text-default 696a73ff a4a5abff
control-primary-background-default 5865f2ff 5865f2ff|control-primary-text-default ffffffff ffffffff|control-secondary-background-default 97979f1f 97979f1f
control-secondary-text-default 28282dff ffffffff|control-critical-primary-background-default d22d39ff d22d39ff|control-critical-primary-text-default ffffffff ffffffff
control-critical-secondary-background-default 97979f1f 97979f1f|control-critical-secondary-text-default b92733ff ffa09bff|control-connected-background-default 008545ff 008545ff
control-connected-text-default ffffffff ffffffff|control-overlay-primary-background-default ffffffff ffffffff|control-overlay-primary-text-default 000000ff 000000ff
card-secondary-bg 97979f1f 97979f1f|background-mod-normal 97979f29 97979f29|background-code 5865f20a 5865f214|interactive-background-selected 97979f3d 97979f33
background-feedback-mod-critical d22d3914 d22d3914|text-feedback-critical b92733ff ffa09bff|background-surface-high ffffffff 393a41ff`.split(/\||\n/).map(l => { const [n, ...v] = l.split(" "); return [n, v.map(x => parseInt(x, 16))]; }));
const rgb = c => [c >>> 24, c >>> 16 & 255, c >>> 8 & 255], lum = c => { const [r, g, b] = c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const over = (c, under) => rgb(c).map((v, i) => v * (c & 255) / 255 + under[i] * (1 - (c & 255) / 255));
// Every text in a tree with its contrast to what is behind it.
const contrasts = (n, bg, color, out = []) => {
    if (n.st?.bg) bg = over(n.st.bg, bg);
    color = n.st?.color ?? color;
    if (n.t === "text" && n.s.trim()) { const [a, b] = [lum(over(color, bg)), lum(bg)].sort((x, y) => y - x); out.push([n.s, +((a + 0.05) / (b + 0.05)).toFixed(1)]); }
    for (const c of n.c ?? []) contrasts(c, bg, color, out);
    return out;
};
const tree = () => C.h("div", null,
    ["primary", "secondary", "dangerPrimary", "dangerSecondary", "overlayPrimary", "positive", "link", "transparent"].map(v => C.h(Button, { variant: v }, "button " + v)),
    C.h(Card, null, C.h("span", null, "card")), C.h(InlineCode, null, "code"),
    C.h(FormSwitch, { title: "switch", description: "about it", value: false }),
    C.h(common.Select, { options: [{ label: "one", value: 1 }], isSelected: v => v === 1 }), C.h(common.Select, { options: [], placeholder: "nothing" }),
    C.h(common.Modal, { title: "title", subtitle: "sub", notice: { type: "critical", message: "notice" }, actions: [{ text: "ok" }] }, C.h("span", null, "content")),
    C.h(common.TabBar, { selectedItem: 1 }, C.h(common.TabBar.Item, { id: 1 }, "tab 1"), C.h(common.TabBar.Item, { id: 2 }, "tab 2")),
    C.h(ChatBarButton, { tooltip: "tip" }, "chat bar"));
const { describe } = await bundle("cinder/ui", { imports: BOOT_IMPORTS });
for (const [i, name] of ["light", "dark"].entries()) {
    await change(Object.fromEntries(Object.entries(T).map(([k, v]) => [k, v[i]])));
    const bad = contrasts(describe(tree(), [], name + "@1:"), rgb(theme["background-surface-high"]), theme["text-default"]).filter(([, c]) => c < 3.5);
    check(`${name}: every text of Cinder's components can be read`, bad, []);
    const off = C.h("div", null, ["primary", "secondary", "dangerPrimary", "dangerSecondary", "overlayPrimary", "positive"].map(v => C.h(Button, { variant: v, disabled: true }, v)));
    const faint = contrasts(describe(off, [], name + "@2:"), rgb(theme["background-surface-high"]), theme["text-default"]).filter(([, c]) => c < 2.4);
    check(`${name}: and those of disabled buttons`, faint, []);
}
theme = null; C.themeChanged();
const plain = nodes(describe(tree(), [], "none@1:"));
const named = asked.filter(n => !/^(no|chat-)/.test(n));
check("no theme: the components' colours as before", plain.filter(n => /^button/.test(n.c?.[0]?.s)).map(n => [hex(n.st.bg), hex(n.st.color)].join()),
    ["#5865f2ff,#ffffffff", "#4e5058ff,#ffffffff", "#da373cff,#ffffffff", "#4e5058ff,#f23f43ff", "#ffffffff,#000000ff", "#248046ff,#ffffffff", ",#00a8fcff", ",#dbdee1ff"]);

await change(Object.fromEntries(Object.entries(T).map(([k, v]) => [k, v[0]])));
const win = describe(C.h(common.Modal, { title: "title", actions: [{ text: "ok" }] }, "content"), [], "win@1:");
check("a window and its footer have the background of Cinder's own windows, on a light theme too", [win, win.c.at(-1)].map(n => hex(n.st.bg)), ["#ffffffff", "#ffffffff"]);

// ---- the names that Cinder's JS and plugins use
// Of the names used, those that Phoenix's theme has itself (looked up in 2.0.101989 and 2.0.102204).
const TOKENS = `background-base-lower background-surface-high border-normal mention-background mention-foreground status-positive text-subtle background-code background-feedback-mod-critical background-feedback-mod-positive background-feedback-mod-warning
background-mod-muted background-mod-normal card-secondary-bg checkbox-background-selected-default control-connected-background-default
control-connected-background-hover control-connected-text-default control-critical-primary-background-default control-critical-primary-background-hover
control-critical-primary-text-default control-critical-secondary-background-default control-critical-secondary-background-hover
control-critical-secondary-text-default control-overlay-primary-background-default control-overlay-primary-background-hover
control-overlay-primary-text-default control-primary-background-default control-primary-background-hover control-primary-text-default
control-secondary-background-default control-secondary-background-hover control-secondary-text-default icon-muted input-placeholder-text-default
interactive-background-selected interactive-text-active message-highlight-background-default modal-background modal-footer-background slider-track-background status-danger status-warning
switch-background-selected-default switch-thumb-background-default text-default text-feedback-critical text-link text-muted`.split(/\s+/);
const files = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.name === "test" || e.name === "node_modules" ? [] : e.isDirectory() ? files(path.join(d, e.name)) : /\.(js|tsx?)$/.test(e.name) ? [path.join(d, e.name)] : []);
const used = new Set(named);   // (Button makes its names)
for (const f of [...files(path.join(R, "js")), ...files(path.join(R, "plugins"))])
    for (const m of fs.readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "").matchAll(/var\(--([a-z0-9-]+)(?=[,)\s])/g)) used.add(m[1]);
check("so does it for the web client's names of a user's state and of notices", ["status-idle", "status-dnd", "status-offline",
    ...["positive", "warning", "danger", "help"].flatMap(k => [`info-${k}-background`, `info-${k}-text`])].filter(n => !STANDS_FOR.has(n)), []);
ok("(names were found)", used.size > 25, [...used].join(" "));
check("Phoenix has every one of them, or Cinder knows what stands for it", [...used].filter(n => !TOKENS.includes(n) && !STANDS_FOR.has(n)).sort(), []);
done();
