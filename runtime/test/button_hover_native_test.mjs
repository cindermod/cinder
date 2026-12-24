// @components/Button where the native side draws hover colours (N.hoverEnd: Linux and Windows): it gets
// the colour with the button, and hovering renders and draws nothing in JS.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let draws = 0, now = 1000, ended = 0, inside = true;
const C = bootCinder({
    now: () => now, uiSet: (slot, json) => { slots.set(slot, json); draws++; }, modalOpen: () => true,
    iconMarker: (path, svg, rgba) => `[${path || "svg"} ${rgba.toString(16)}]`, hoverEnd: () => { ended++; }, pointerInside: () => inside,
});
const { Button } = await bundle("@components/Button", { imports: BOOT_IMPORTS });
const { openModal } = await bundle("@utils/modal", { imports: BOOT_IMPORTS });

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join("");
const modal = () => JSON.parse([...slots].findLast(([k]) => k.startsWith("modal:"))[1]);
const find = label => nodes(modal()).find(x => x.t === "div" && x.st?.bg !== undefined && text(x) === label);
const settle = async () => { for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
const hex = n => n === undefined ? n : "#" + (n >>> 8).toString(16).padStart(6, "0");

let renders = 0, entered = 0;
const Body = () => (renders++, C.h("div", null,
    C.h(Button, { variant: "secondary", onClick() {} }, "Copy"),
    C.h(Button, { variant: "primary", onClick() {}, onMouseEnter: () => entered++ }, "Save"),
    C.h(Button, { variant: "primary", disabled: true, onClick() {} }, "Off"),
    C.h("div", null, C.h("phoenix-icon", { name: "Lock", color: "var(--text-muted)" }), C.h("svg", { fill: "var(--text-danger)" }, C.h("path", { d: "M0 0" })),
        C.h("phoenix-icon", { name: "Pin", color: "#ff0000" }))));
openModal(() => C.h(Body));
await settle();
check("the colour under the mouse goes with the button", ["Copy", "Save", "Off"].map(l => hex(find(l).hbg)), ["#6d6f78", "#4752c4", undefined]);
const { bgv, colorv } = find("Copy").st;
check("Phoenix's names of its colours go with them, for the theme shown", [bgv, colorv, find("Copy").hbgv],
    ["control-secondary-background-default", "control-secondary-text-default", "control-secondary-background-hover"]);
check("an icon whose colour is one of the theme's is drawn in its text's, a fixed one keeps it",
    nodes(modal()).filter(x => x.s?.startsWith("[")).map(x => [x.s, x.st?.colorv, hex(x.st?.color)]),
    [["[icons/Lock.svg 0]", "text-muted", "#949ba4"], ["[svg 0]", "text-danger", "#fa777c"], ["[icons/Pin.svg ff0000ff]", undefined, undefined]]);
check("they still watch the mouse", ["Copy", "Save", "Off"].map(l => find(l).hv ?? 0), [1, 1, 0]);

const id = find("Copy").click;
const soon = async () => { for (let i = 0; i < 3; i++) { now += 20; C.tick(); await new Promise(r => setImmediate(r)); } };
for (const r = renders; renders === r;) await soon();   // right after the once-a-second render
const before = [draws, renders];
C.uiClick(id, 3);
await soon();
check("hovering: nothing rendered or drawn by JS", [draws, renders], before);
check("its own colour stays in the description", hex(find("Copy").st.bg), "#4e5058");
C.uiClick(find("Save").click, 3);
await settle();
check("a plugin's onMouseEnter still runs", entered, 1);
check("the click id stays the same", find("Copy").click, id);

inside = false;
await settle();
check("the pointer left the window: the native side is told once", ended, 1);
done();
