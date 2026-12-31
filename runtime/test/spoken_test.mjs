// What a screen reader is told about plugins' elements (cinder/ui.js spoken; the native side: ui/native_page.cpp
// spoken_as): a name for everything that is clicked, and which of it is a link.
import { BOOT_IMPORTS, bootCinder, bundle, check, done } from "./harness.mjs";

const slots = new Map();
let now = 1000;
const C = bootCinder({ now: () => now, uiSet: (slot, json) => { slots.set(slot, json); }, modalOpen: () => true, imageMarker: () => "[picture]" });
const { ChatBarButton } = await bundle("@api/ChatButtons", { imports: BOOT_IMPORTS });
const { Tooltip } = await bundle("@webpack/common", { imports: BOOT_IMPORTS });
const { openModal } = await bundle("@utils/modal", { imports: BOOT_IMPORTS });

const nodes = t => t ? [t, ...(t.c ?? []).flatMap(nodes)] : [];
const settle = async () => { for (let i = 0; i < 3; i++) { now += 300; C.tick(); await new Promise(r => setImmediate(r)); } };
const icon = () => C.h("svg", { viewBox: "0 0 24 24", width: 20, height: 20 }, C.h("path", { d: "M0 0h24v24z" }));
const click = { onClick() {} };

openModal(() => C.h("div", { "aria-label": "Not clicked" },
    C.h(ChatBarButton, { tooltip: "Send without typing", ...click }, icon()),
    C.h(ChatBarButton, { tooltip: "Raw text", onContextMenu() {} }, icon()),
    C.h(Tooltip, { text: "Remove" }, p => C.h("div", { ...p, ...click }, icon())),
    C.h("div", { title: "  From the title ", ...click }, icon()),
    C.h("a", { href: "https://example.com", ...click }, "Read more"),
    C.h("div", { role: "link", "aria-label": "Named link", ...click }, "text"),
    C.h("a", { role: "button", ...click }, "Text button"),
    C.h("img", { src: "https://example.com/a.png", alt: "A lantern", ...click }),
    C.h("div", { "aria-label": "Hidden", "aria-hidden": true, ...click }, icon()),
    C.h("div", { "aria-label": "Only hovered", onMouseEnter() {} }, "text"),
    C.h("div", { "aria-label": "a".repeat(198) + "🇳🇴 tail", ...click }, icon()),
    C.h("div", { "aria-label": "b".repeat(198) + "👍🏾 tail", ...click }, icon()),
    C.h("div", { "aria-label": "c" + "\u0301".repeat(250), ...click }, icon()),
    C.h("div", { "aria-label": "x".repeat(500), ...click }, icon()),
    C.h("div", { "aria-label": "x".repeat(199) + "\u{1F525}", ...click }, icon())));
await settle();
const all = nodes(JSON.parse([...slots].findLast(([k]) => k.startsWith("modal:"))[1])).filter(n => n.t === "div");
const told = n => [n.al ?? null, n.link ?? 0];
check("what is clicked", all.filter(n => n.ptr).map(told), [
    ["Send without typing", 0], ["Raw text", 0], ["Remove", 0], ["From the title", 0], [null, 1], ["Named link", 1], [null, 0],
    ["A lantern", 0], [null, 0], ["a".repeat(198), 0], ["b".repeat(198), 0],
    ["c" + "\u0301".repeat(199), 0], ["x".repeat(200), 0], ["x".repeat(199), 0]]);
check("what is hidden is left out, but clicked as before", all.filter(n => n.ah).map(n => [n.ptr, n.click > 0, ...told(n)]), [[1, true, null, 0]]);
check("nothing else has a name or is a link", all.filter(n => !n.ptr && (n.al || n.link || n.ah)), []);
done();
