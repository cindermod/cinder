// Discord's Tooltip as Cinder draws it in a plugin's elements (js/@webpack/common.js): the bubble is a layer without a
// size next to what is hovered, and what is hovered stays where it was, also in a parent that is wider.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000;
let room, kept;
const asked = [];
const C = bootCinder({
    now: () => now, uiSet: (slot, json) => { slots.set(slot, json); }, modalOpen: () => true,
    hoverRoom: id => (asked.push(id), room),
});
const [{ Tooltip, TooltipContainer }, { openModal }] = await bundle(["@webpack/common", "@utils/modal"], { imports: BOOT_IMPORTS });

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

// In a window on Linux, which cuts the bubble off: told where what is hovered is in there (N.hoverRoom), it stays inside.
const END = 3, LONG = "A long name of something, longer than most are";   // 46 letters: taken for 46 * 8 + 24 = 392 wide
const over = async (text, at, props) => {
    room = at;
    const key = openModal(() => C.h(TooltipContainer, { text, ...props }, "Label")), node = () => JSON.parse(slots.get("modal:" + key));
    const settle = async () => { for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
    await settle();
    asked.length = 0;
    const find = (n, is) => is(n) ? n : (n.c ?? []).map(c => find(c, is)).find(Boolean);
    C.uiClick(find(node(), n => n.hv).click, 3);
    await settle();
    const layer = find(node(), n => n.st?.layer), tip = layer.c[0];
    const column = find(node(), n => n.c?.includes(layer) || (n.c ?? []).some(c => c.st?.layer));
    kept = { align: column.st.align, child: column.c.find(c => c.hv)?.st };
    return { justify: layer.st.justify, align: layer.st.align, m: tip.st.m, w: tip.st.w, h: tip.st.h, inner: tip.c[0].st.h };
};
const CENTER = 4, plain = { justify: CENTER, align: START, m: [-40, 0, 0, 0], w: undefined, h: 32, inner: 30 };
check("in the middle of the window: over the middle, as ever", await over(LONG, [200, 40, 200]), plain);
check("what is hovered keeps its width, the layer is at its middle", kept, { align: CENTER, child: { w: 40.5 } });
check("asked for the element that is hovered, once", asked.length === 1 && asked[0] > 0, true);
check("near the left edge: from there on", await over(LONG, [12, 40, 448]), { ...plain, justify: START, m: [-40, 0, 0, 4 - 32] });
check("near the right edge: up to there", await over(LONG, [448, 40, 12]), { ...plain, justify: END, m: [-40, 4 - 32, 0, 0] });
check("a short one near the edge that fits", await over("Tip", [12, 40, 448]), plain);
check("wider than the window: in lines, on its lower edge", await over(LONG, [12, 40, 248]),
    { justify: START, align: END, m: [0, 0, 8, 4 - 32], w: 292, h: undefined, inner: undefined });
check("the same below", await over(LONG, [12, 40, 248], { position: "bottom" }), { justify: START, align: START, m: [8, 0, 0, 4 - 32], w: 292, h: undefined, inner: undefined });
check("letters as wide as high", (await over("\u6f22".repeat(12), [12, 40, 448])).justify, START);   // 12 * 15 + 24 = 204
check("not known, or no window to speak of: over the middle", [await over(LONG, undefined), await over(LONG, [1, 40, 1])], [plain, plain]);
done();
