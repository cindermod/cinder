// Node test: a plugin's window in a low window of Discord (@utils/modal, cinder/ui.js convertImg). Pictures keep their
// room, what comes after them starts below them, header and footer stay, and only the content scrolls.
// The boxes are laid out here as Phoenix does it (flexbox, a column): what is too high for its box is taken from the
// children by their height, but none gets less than its own content needs, a scrolling one can get any height, and a box
// that is "fixed" (flex-shrink 0 in ui/native_page.cpp tree_style) keeps its own.
// Run: node runtime/test/modal_low_window_test.mjs
import { bootCinder, BOOT_IMPORTS, bundle, check, done, ok } from "./harness.mjs";

bootCinder({ now: () => 1000, imageMarker: src => `[img:${src}]`, log: () => { } });
const [{ describe }, { example, image, list }] = await bundle(["cinder/ui", { ts: `
    import { Modal } from "@webpack/common";
    import { ModalRoot } from "@utils/modal";
    const h = globalThis.__cinder.h;
    const rows = () => h("div", { style: { display: "flex", flexDirection: "column" } }, ...Array.from({ length: 9 }, () => h("div", { style: { height: 40 } }, "a row", h("div", {}, "its value"))));
    // As ServerInfo's: a banner, then rows of text.
    export const example = () => Modal({ title: "Server", onClose() { }, actions: [{ text: "OK", onClick() { } }],
        children: [h("img", { src: "https://cdn.discordapp.com/b.png", style: { width: 594, height: 334 } }), rows()] });
    export const image = style => h("img", { src: "https://cdn.discordapp.com/b.png", style });
    export const list = () => h("div", { style: { display: "flex", flexDirection: "column", maxHeight: 100, overflowY: "auto" } },
        ...Array.from({ length: 5 }, () => h("img", { src: "https://cdn.discordapp.com/b.png", width: 40, height: 40 })));
` }], { imports: BOOT_IMPORTS });

const LINE = 20;
const column = n => n.dir !== "row";
const pad = n => (n.st?.p?.[0] ?? 0) + (n.st?.p?.[2] ?? 0);
// The height of what is in it.
function content(n) {
    if (n.t === "text") return n.st?.size ? n.st.size : LINE;
    const kids = (n.c ?? []).map(natural);
    return pad(n) + (column(n) ? kids.reduce((a, b) => a + b, 0) + (n.st?.gap ?? 0) * Math.max(0, kids.length - 1) : Math.max(0, ...kids));
}
const natural = n => Math.min(n.st?.h ?? content(n), n.st?.maxh ?? Infinity);
const least = n => n.st?.fixed ? natural(n) : n.st?.scroll || n.st?.clip ? 0 : Math.min(natural(n), content(n));
// [{ n, top, height }] of a column's children, when it has `height`.
function place(n, height) {
    const kids = n.c, base = kids.map(natural), gap = n.st?.gap ?? 0;
    let over = base.reduce((a, b) => a + b, 0) + gap * (kids.length - 1) + pad(n) - height;
    const got = [...base];
    for (let round = 0; over > 0.01 && round < 20; round++) {
        const can = kids.map((k, i) => got[i] > least(k) + 0.01 ? base[i] : 0), all = can.reduce((a, b) => a + b, 0);
        if (!all) break;
        const take = over;
        kids.forEach((k, i) => {
            const less = Math.min(got[i] - least(k), take * can[i] / all);
            if (can[i]) { got[i] -= less; over -= less; }
        });
    }
    let top = n.st?.p?.[0] ?? 0;
    return kids.map((k, i) => { const at = { n: k, top, height: got[i] }; top += got[i] + gap; return at; });
}
const isImage = n => n.c?.[0]?.s?.startsWith("[img:");

const root = describe(example());
ok("the window is no higher than Discord's leaves room for", root.st.fit === 1 && root.st.clip === 1);
const body = root.c.find(n => n.st.scroll);
for (const most of [240, 404, 504, 1344]) {
    const parts = place(root, Math.min(natural(root), most));
    const last = parts.at(-1), inside = parts.find(p => p.n === body);
    ok(`${most} px: header and footer are whole`, parts.every(p => p.n === body || p.height === natural(p.n)));
    ok(`${most} px: the footer is in the window`, last.top + last.height <= most + 0.1, `ends at ${last.top + last.height}`);
    const kids = place(body, inside.height), at = kids.findIndex(k => isImage(k.n));
    check(`${most} px: the picture keeps its height`, kids[at].height, 334);
    ok(`${most} px: the text starts below the picture`, kids[at + 1].top >= kids[at].top + 334, `at ${kids[at + 1].top}`);
}
check("a list of pictures: each keeps its height", place(describe(list()), 100).map(k => k.height), [40, 40, 40, 40, 40]);
for (const [name, style] of [["a size of its own", { width: 48, height: 48 }], ["no size", {}], ["a round one", { width: 20, height: 20, borderRadius: "50%" }]])
    check(`a picture with ${name} keeps it`, describe(image(style)).st.fixed, 1);

// The background is the theme's (tree_window.h), but a window with one of its own keeps that.
const { own, none } = await bundle({ ts: `
    import { ModalRoot } from "@utils/modal";
    export const own = () => ModalRoot({ style: { background: "#123456" }, children: "x" });
    export const none = () => ModalRoot({ style: { background: "transparent" }, children: "x" });
` });
check("the background: the theme's, #313338 without one", [root.st.themeBg, root.st.bg >>> 0], [1, 0x313338ff]);
check("one of its own", [describe(own()).st.themeBg, describe(own()).st.bg >>> 0], [undefined, 0x123456ff]);
check("none", [describe(none()).st.themeBg, describe(none()).st.bg], [undefined, undefined]);
done();
