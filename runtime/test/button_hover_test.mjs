// @components/Button under the mouse where the native side doesn't draw hover colours (macOS; the others:
// button_hover_native_test): the hover background, and that only its own button changes.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let draws = 0, now = 1000;
const C = bootCinder({ now: () => now, uiSet: (slot, json) => { slots.set(slot, json); draws++; }, modalOpen: () => true }, { without: ["hoverEnd"] });
const { Button } = await bundle("@components/Button", { imports: BOOT_IMPORTS });
const { openModal } = await bundle("@utils/modal", { imports: BOOT_IMPORTS });

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const text = t => nodes(t).map(x => x.s ?? "").join("");
const modal = () => JSON.parse([...slots].findLast(([k]) => k.startsWith("modal:"))[1]);
const find = label => nodes(modal()).find(x => x.t === "div" && x.st?.bg !== undefined && text(x) === label);
const settle = async () => { for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
const hex = n => "#" + (n >>> 8).toString(16).padStart(6, "0");
const bg = label => hex(find(label).st.bg);

let clicked = 0, entered = 0;
openModal(() => C.h("div", null,
    C.h(Button, { variant: "secondary", onClick: () => clicked++ }, "Copy"),
    C.h(Button, { variant: "primary", onClick() {}, onMouseEnter: () => entered++ }, "Save"),
    C.h(Button, { variant: "primary", disabled: true, onClick() {} }, "Off"),
    C.h(Button, { color: "red", style: { background: "#123456" }, onClick() {} }, "Own colour"),
    C.h(Button, { variant: "primary" }, "No click")));
await settle();
check("at rest", ["Copy", "Save", "Off", "Own colour", "No click"].map(bg), ["#4e5058", "#5865f2", "#5865f2", "#123456", "#5865f2"]);
check("the text is in the middle, also of a full-width button", ["Copy", "Save", "Off"].map(l => find(l).st.center), [1, 1, 1]);
check("which ones watch the mouse", ["Copy", "Save", "Off", "Own colour", "No click"].map(l => find(l).hv ?? 0), [1, 1, 0, 0, 0]);

C.uiClick(find("Copy").click, 3);
await settle();
check("hovered: only that one", [bg("Copy"), bg("Save")], ["#6d6f78", "#5865f2"]);
check("hovering clicks nothing", clicked, 0);
C.uiClick(find("Copy").click, 0);
await settle();
check("still hovered after a click", [bg("Copy"), clicked], ["#6d6f78", 1]);

const before = draws;
C.uiClick(find("Copy").click, 3);
await settle();
check("the same state again draws nothing", draws, before);

C.uiClick(find("Copy").click, 4);
C.uiClick(find("Save").click, 3);
await settle();
check("moved to the next button", [bg("Copy"), bg("Save"), entered], ["#4e5058", "#4752c4", 1]);
C.uiClick(find("Save").click, 4);
await settle();
check("left", bg("Save"), "#5865f2");
done();
