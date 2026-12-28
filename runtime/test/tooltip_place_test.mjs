// Discord's Tooltip as Cinder draws it in a plugin's elements (js/@webpack/common.js): the bubble is a layer without a
// size next to what is hovered, and what is hovered stays where it was, also in a parent that is wider.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000;
const C = bootCinder({ now: () => now, uiSet: (slot, json) => { slots.set(slot, json); }, modalOpen: () => true });
const { Tooltip } = await bundle("@webpack/common", { imports: BOOT_IMPORTS });
const { openModal } = await bundle("@utils/modal", { imports: BOOT_IMPORTS });

const START = 2;   // js/cinder/ui.js ALIGN
const shown = async (props, style) => {
    const key = openModal(() => C.h("div", { style: { width: 300 } }, C.h(Tooltip, { text: "A tip", ...props }, p => C.h("div", { ...p, style }, "Label"))));
    for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); }
    return JSON.parse(slots.get("modal:" + key)).c[0];
};
const has = (n, what) => JSON.stringify(n).includes(`"s":"${what}"`);   // a text, not a name for a screen reader

const off = await shown({});
check("not hovered: the child alone", [has(off, "Label"), has(off, "A tip")], [true, false]);

const row = await shown({ forceOpen: true }), column = row.c?.[0], [bubble, child] = column?.c ?? [];
check("the child's column is as wide as the child", [row.dir, row.c.length, column.dir ?? "col"], ["row", 1, "col"]);
check("the bubble is a layer without a size before it, hung from its top", [has(bubble, "A tip"), bubble.st.w, bubble.st.h, bubble.st.layer, bubble.st.align], [true, 0, 0, 1000, START]);
check("the child is as it was", { ...child, click: 0 }, { ...off, click: 0 });
check("below: after it", (await shown({ forceOpen: true, position: "bottom" })).c[0].c.map(n => has(n, "A tip")), [false, true]);

const wide = await shown({ forceOpen: true }, { width: "100%" });
check("a child as wide as its parent keeps that", [wide.dir ?? "col", has(wide.c[1], "Label")], ["col", true]);
done();
