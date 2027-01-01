// Node test: the elements and the question window that plugins take from @webpack/common (cinder/commonComponents).
// Run: node runtime/test/webpack_components_test.mjs
import { bootCinder, bundle, check, done, ok } from "./harness.mjs";

const uiSlots = new Map(), opened = [], closing = [], on = new Set(["Fish", "Cats"]);
let now = 1000, windows = true;
const C = bootCinder({
    now: () => now, uiSet: (slot, json) => uiSlots.set(slot, json),
    imageMarker: (src, w, h, radius) => `${src} ${w}x${h} ${radius}`,
    modalOpen: key => { if (windows) opened.push(key); return windows; }, modalClose: key => { closing.push(key); return true; },   // (Phoenix says a moment later that it is closed)
    pluginEnabled: name => on.has(name), pluginSettings: () => undefined,
}, { allowErrors: /ui click|Cows/ });
const [common, { renderAll, addSlotRenderer, removeSlotRenderer }, headings, { hasModalOpen }, { ConfirmModal: OurConfirmModal }] = await bundle(["@webpack/common", "cinder/ui", "@components/Heading", "@utils/modal", "@components/ConfirmModal"], { user: true });
const { Alerts, Avatar, Clickable, ConfirmModal, MaskedLink, ScrollerAuto, ScrollerNone, ScrollerThin } = common;
const h = C.h;

const nodes = (t, out = []) => { if (t) { out.push(t); for (const c of t.c ?? []) nodes(c, out); } return out; };
const text = t => t.t === "text" ? t.s : (t.c ?? []).map(text).join("");
const settle = async () => { for (let n = 0; n < 2; n++) { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); now += 300; for (const key of closing.splice(0)) C.modalClosed(key); C.tick?.(); renderAll(); } };
const look = tree => JSON.stringify(tree, (k, v) => k === "sid" ? undefined : v);   // (a scrolling box has a name of its own)
const draw = (...args) => {
    const render = () => h(...args);
    addSlotRenderer("chatbar", render); renderAll();
    const tree = JSON.parse(uiSlots.get("chatbar"));
    removeSlotRenderer("chatbar", render); renderAll();
    return tree;
};

// ---- elements
let clicks = 0;
const box = draw(Clickable, { tag: "span", onClick: () => clicks++, focusProps: {}, innerRef: {} }, "Press here");
const pressed = nodes(box).find(n => n.click);
ok("Clickable can be clicked", pressed && text(pressed) === "Press here", JSON.stringify(box));

const plain = draw("div", { style: { display: "flex", flexDirection: "column", maxHeight: 50, overflowY: "auto" } }, "much");
for (const [name, Scroller] of Object.entries({ ScrollerThin, ScrollerAuto, ScrollerNone })) {
    check(`${name}: with a height it scrolls`, draw(Scroller, { style: { maxHeight: 50 }, fade: true }, "much"), plain, look);
    check("... without one it is as high as what is in it", draw(Scroller, { style: { overflow: "hidden" } }, "much"), draw("div", { style: { display: "flex", flexDirection: "column" } }, "much"));
}
check("a row: nothing scrolls sideways", draw(ScrollerThin, { orientation: "horizontal", style: { maxHeight: 50 } }, "much"), draw("div", { style: { display: "flex", flexDirection: "row", maxHeight: 50 } }, "much"));

const face = { src: "https://cdn.discordapp.com/embed/avatars/0.png" };
const picture = draw(Avatar, { ...face, size: "SIZE_32" }), withDot = draw(Avatar, { ...face, size: 32, status: "online" });
check("Avatar is the picture in its size, round", text(picture), `${face.src} 32x32 16`);
check("... with a dot only for a status", [nodes(picture).length, nodes(withDot).length], [nodes(picture).length, nodes(picture).length + 2]);
check("... and none for an unknown one", nodes(draw(Avatar, { ...face, size: 32, status: "unknown" })).length, nodes(picture).length);
ok("... drawn without a picture, too", draw(Avatar, { size: "SIZE_40" }));

const link = draw(MaskedLink, { href: "https://example.com/", title: "Example" });
check("MaskedLink shows its title", text(link), "Example");
check("the headings", ["HeadingPrimary", "HeadingSecondary", "HeadingTertiary"].map(n => JSON.stringify(draw(headings[n], null, "Title"))), ["h2", "h3", "h4"].map(tag => JSON.stringify(draw(headings.Heading, { tag }, "Title"))));
check("ConfirmModal is the one from @components", ConfirmModal === OurConfirmModal, true);

// ---- Alerts
const shown = () => [...uiSlots].filter(([k, v]) => k.startsWith("modal:") && v && v !== "null").map(([, v]) => JSON.parse(v));
const button = name => nodes(shown()[0]).find(x => x.click && text(x).trim() === name);
const press = async name => { C.uiClick(button(name).click, 0); await settle(); };
let did = [];
const said = word => () => { did.push(word); };
const ask = async extra => { did = []; Alerts.show({ title: "Delete it?", body: h("b", null, "It is gone then."), confirmText: "Delete", cancelText: "Keep", onConfirm: said("yes"), onCancel: said("no"), onCloseCallback: said("closed"), ...extra }); await settle(); };

await ask();
check("a window with the question and its buttons", [shown().length, text(shown()[0]).includes("Delete it?"), text(shown()[0]).includes("It is gone then."), !!button("Delete"), !!button("Keep"), did], [1, true, true, true, true, []]);
await press("Delete");
check("yes: that function runs, and the window is gone", [did, shown().length], [["yes", "closed"], 0]);
await ask(); await press("Keep");
check("no: only the other one", did, ["no", "closed"]);
await ask(); Alerts.close(); await settle();
check("closed: neither", [did, shown().length], [["closed"], 0]);
await ask();
{ const a = button("Delete").click, b = button("Keep").click; C.uiClick(a, 0); C.uiClick(a, 0); C.uiClick(b, 0); await settle(); }
check("three quick clicks: the first one counts, once", did, ["yes", "closed"]);
await ask({ cancelText: undefined, confirmText: undefined });
check("without the texts there is one button", [!!button("Okay"), !!button("Keep")], [true, false]);
await press("Okay");
await ask({ secondaryConfirmText: "Delete all", onConfirmSecondary: said("all") }); await press("Delete all");
check("the third button", did, ["all", "closed"]);
await ask({ onConfirm() { throw new Error("broken"); } }); await press("Delete");
check("a function that fails leaves no window behind", shown().length, 0);

await ask(); Alerts.show({ title: "The second", onConfirm: said("second") }); await settle();
check("one at a time", [shown().length, text(shown()[0]).includes("Delete it?")], [1, true]);
await press("Keep");
check("... then the next", [shown().length, text(shown()[0]).includes("The second")], [1, true]);
await press("Okay");
check("... with its own function", did, ["no", "closed", "second"]);

let answer = "waiting";
const confirm = async () => { answer = "waiting"; Alerts.confirm({ title: "Sure?", confirmText: "Yes" }).then(v => { answer = v; }); await settle(); };
await confirm(); check("confirm waits", answer, "waiting");
await press("Yes"); check("... yes", answer, true);
await confirm(); await press("Cancel"); check("... no", answer, false);
await confirm(); Alerts.close(); await settle(); check("... closing it is a no", answer, false);
windows = false;
await ask(); await confirm();
check("where there are no windows, nobody said yes", [did, answer, shown().length], [["closed"], false, 0]);
windows = true;

// A plugin that is switched off: its questions go, the open one too, and those of others stay.
const all = [];
const plugin = (name, start) => C.definePlugin({ name, description: "", authors: [], start });
C.beginUser();
plugin("Fish", () => {
    Alerts.show({ title: "Fish", confirmText: "Fish", onConfirm: () => all.push("fish yes"), onCloseCallback: () => { all.push("fish closed"); Alerts.show({ title: "Fish again" }); } });
    Alerts.show({ title: "More fish", onCancel: () => all.push("more no"), onCloseCallback: () => { all.push("more closed"); Alerts.show({ title: "Fish again" }); } });
    Alerts.confirm({ title: "And fish" }).then(v => all.push(`fish ${v}`));
});
plugin("Cats", () => Alerts.show({ title: "Cats", onConfirm: () => all.push(C.currentOwner()) }));
plugin("Cows", () => { Alerts.show({ title: "Cows" }); throw new Error("no start"); });
C.endUser(); C.sync(); await settle();
check("the first of several", [shown().length, text(shown()[0]).includes("Fish"), all], [1, true, []]);
const yes = button("Fish").click;
on.delete("Fish"); C.sync(); C.uiClick(yes, 0); await settle();
check("switched off: nothing of it is asked any more, and the next plugin's comes", shown().map(t => text(t).includes("Cats")), [true]);
check("... each of its questions was closed, and nobody said yes or no", all.splice(0).sort(), ["fish closed", "fish false", "more closed"]);
C.runAs("Fish", () => Alerts.show({ title: "Late fish" })); await settle();
await press("Okay");
check("what it asks when it is off already isn't shown", shown().length, 0);
check("a button's function runs as its plugin's", all.splice(0), ["Cats"]);
on.add("Fish"); C.sync(); await settle();
check("switched on it asks again", [shown().length, text(shown()[0]).includes("Fish")], [1, true]);
C.removeUsers('["Fish"]'); await settle();
check("its file was taken away: the same", shown().length, 0);
on.add("Cows"); C.sync(); await settle();
check("a plugin whose start failed asks nothing", shown().length, 0);
C.runAs("Birds", () => Alerts.show({ title: "Birds" })); await settle();   // (a file can ask before it defines its plugin)
const birds = shown().length;
for (const fn of C.removed) fn("Birds"); await settle();
check("the question of a file that is taken away before it has a plugin goes, too", [birds, shown().length], [1, 0]);
ok("nothing is left", !opened.some(hasModalOpen));

done();
