// Icons of plugins in Discord's React Native client (runtime/host/react-native/lib/picture.js): Discord's by
// name, and the ones that plugins draw as SVG, from the plugins' normal files.
import { startPhone } from "./phone.mjs";
import { makeBox } from "./phone_composer.mjs";
import { makeDiscord, others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const MINE = ["composer.text", "composer.refuse", "commands", "slot.chatbar", "wait", "image.inline"];
const start = async (plugins = [], { theme = "dark", settings, ...options } = {}) => {
    const box = makeBox(), d = makeDiscord(options), system = others();
    for (const id of MINE) delete system[id];
    d.theme = theme;
    const p = await startPhone({ plugins, settings, system, discord: { ...d.files, ...box.files } });
    p.C.flux("READY", JSON.stringify({ d: { user: { id: "10", username: "me" }, session_id: "x", private_channels: [{ id: "1", type: 1, recipient_ids: ["20"] }] } }));
    p.C.setSelected("1");
    const next = async () => { for (let i = 0; i < 3; i++) { p.tick(500); for (let j = 0; j < 4; j++) await p.settle(); } };
    await next();
    return { box, d, p, next, h: p.C.h, openModal: p.shim("@utils/modal").openModal };
};
// Every colour that a part of the picture names, in order; parts inside a mask on their own.
const colors = xml => { const [masks, rest] = [xml.match(/<mask[^]*?<\/mask>/g) ?? [], xml.replace(/<mask[^]*?<\/mask>/g, "")];
    const named = t => [...t.matchAll(/<(\w+)[^>]*?\s(fill|stroke)="([^"]*)"/g)].map(m => `${m[1]} ${m[3]}`); return { rest: named(rest), masks: masks.flatMap(named) }; };

{   // ---- the message box: SilentMessageToggle (a mask), SendTimestamps (fill="none") ----
    const { box, d, p, next } = await start(["silentMessageToggle", "sendTimestamps"]);
    const chat = box.open(p, "1");
    await next();
    const svgs = () => chat.root.all("Svg").map(s => s.props);
    const bell = () => svgs().find(s => s.xml.includes("vc-silent-msg-mask")), calendar = () => svgs().find(s => !s.xml.includes("vc-silent-msg-mask"));
    check("each its own picture, as large as Discord's", svgs().map(s => [s.width, s.height]), [[20, 20], [20, 20]]);
    check("outlines stay outlines: only the part with a colour gets the button's", colors(calendar().xml).rest, ["svg tint", "g none", "path tint"]);
    ok("nothing is drawn black", !/#000|black/.test(svgs().map(s => s.xml.replace(/<mask[^]*?<\/mask>/g, "")).join()));
    check("a mask keeps white and black, which show and hide", colors(bell().xml), { rest: ["svg tint", "path tint", "path tint"], masks: ["path #fff", "path #000"] });
    chat.root.all("Pressable")[svgs().indexOf(bell())].props.onPress();
    await next();
    check("on: the bell without the line through it", svgs().map(s => /<mask/.test(s.xml)), [false, false]);
    check("nothing else was loaded for it", [d.log, p.failed], [[], []]);
}
for (const theme of ["dark", "light"]) {   // ---- a window, in both themes ----
    const { d, p, next, h, openModal } = await start([], { theme });
    openModal(() => h("div", {},
        h("svg", { viewBox: "0 0 24 24", width: 20 }, h("path", { d: "M1 1" })),
        h("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor" }, h("path", { d: "M2 2" })),
        h("svg", { viewBox: "0 0 24 24", color: "#b5bac1" }, h("path", { fill: "currentColor", d: "M3 3" })),
        h("span", { style: { color: "var(--text-danger)" } }, h("svg", { viewBox: "0 0 24 24" }, h("path", { d: "M4 4" }))),
        h("svg", { viewBox: "0 0 24 24", fill: "#123456" }, h("path", { d: "M5 5" })),
        h("phoenix-icon", { name: "Copy" }), h("phoenix-icon", { name: "Copy", color: "var(--text-muted)" }), h("phoenix-icon", { name: "NoSuchIcon", "aria-label": "Label" })));
    await next();
    const { root } = d.sheets.at(-1), own = `${theme}(INTERACTIVE_ICON_DEFAULT)`;
    check(`${theme}: without any fill, outlines, the plain grey, a colour of the theme, and its own`, root.all("Svg").map(s => colors(s.props.xml).rest),
        [[`svg ${own}`], ["svg none"], [`svg ${own}`, `path ${own}`], [`svg ${theme}(TEXT_FEEDBACK_CRITICAL)`], ["svg #123456ff"]]);
    ok(`${theme}: the outlines have the colour`, root.all("Svg")[1].props.xml.includes(`stroke="${own}"`), root.all("Svg")[1].props.xml);
    check(`${theme}: Discord's icons by name take the theme's colour themselves`, root.all("Icon").map(i => [i.props.name, i.props.color?.token]), [["Copy", undefined], ["Copy", "TEXT_MUTED"]]);
    check(`${theme}: the label of one that Discord doesn't have`, root.all("Text").map(t => t.children[0]), ["Label"]);
    check(`${theme}: nothing failed`, [p.failed, p.reports.filter(r => !["running", "messages"].includes(r)), d.log], [[], [], []]);
}
{   // ---- the same few icons in a long list ----
    const { d, next, h, openModal } = await start();
    const icon = (i, more) => h("svg", { viewBox: "0 0 16 16", width: 16 }, h("path", { d: `M${i} 0` }), more);
    openModal(() => h("div", {}, Array.from({ length: 300 }, (_, i) => h("div", { key: i }, `row ${i} `, icon(i % 3))), icon(9, h("broken", {}))));
    await next();
    const { root } = d.sheets.at(-1);
    check("each is read once, however many rows show it", [root.all("Svg").length, d.parsed.length], [300, 4]);
    check("one that can't be read isn't drawn, and is asked for once", [root.all("Text").length, d.parsed.filter(x => x.includes("broken")).length], [300, 1]);
    const { kept } = await import("../host/react-native/lib/picture.js");
    const keep = kept(3), made = [], get = k => keep(k, () => { made.push(k); return k; });
    for (const k of ["a", "b", "c", "a", "d", "a", "c", "b"]) get(k);
    check("only the last ones used are kept", made, ["a", "b", "c", "d", "b"]);
}
{   // ---- a menu ----
    const { d, p, h } = await start(["quickMention"]);
    p.C.plugins.find(x => x.name === "QuickMention").contextMenus.message = c => c.push(h("MenuItem", { id: "a", label: "Mine", icon: () => h("svg", { viewBox: "0 0 1 1" }, h("path", { d: "M1 1" })), action() { } }));
    const menu = await d.show(p, "modules/messages/native/long_press/LongPressMessageActionSheet.tsx", { channel: { id: "1" }, message: { id: "1", channel_id: "1", state: "SENT", content: "x", author: { id: "3" } } });
    const [icon] = menu.all("Row").find(r => r.props.label === "Mine").children;
    check("the size and colour of the row's own icons", [icon.props.width, colors(icon.props.xml).rest], [24, ["svg dark(TABLEROW_ICON)"]]);
}
{   // ---- a Discord that can't draw them ----
    const { d, h, openModal, next } = await start([], { without: ["npm:svg"] });
    openModal(() => h("div", {}, h("svg", { viewBox: "0 0 1 1", "aria-label": "Warning" }), h("svg", { viewBox: "0 0 1 1" }), "text"));
    await next();
    check("the label or nothing, and the window opens", d.sheets.at(-1).root.all("Text").map(t => t.children[0]), ["Warning", "text"]);
    ok("nothing else was loaded", !d.log.length, d.log);
}
done();
