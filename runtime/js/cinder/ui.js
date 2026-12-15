// Plugin elements in Phoenix's own UI (Vencord's ServerListAPI, MessageAccessoriesAPI, ...).
//
// Phoenix has no DOM: a plugin's element tree (JSX through Cinder.h, so function components are
// already called) is turned into a small description that the native side builds GPUI elements
// from (ui/ui_inject.cpp) at a slot, e.g. "serverlist-above". Text and icons (<svg>, PhoenixIcon)
// become text runs, elements become boxes (a row when their children flow inline, a column when
// they stack), and a subset of CSS is kept: color, fontSize, fontWeight, padding, margin, width,
// textAlign, background, borderRadius, gap. onClick works on any element.
//
// Slots are rendered again when something changes (any Flux event, at most every 250 ms, and once
// a second), and sent to the native side only when the description changed.

const C = globalThis.__cinder;
const N = globalThis.__native;

const INLINE = new Set(["span", "strong", "b", "em", "i", "a", "small", "code", "u", "s", "label", "time"]);
const BOLD = new Set(["strong", "b"]);

const px = v => {
    if (typeof v === "number") return v;
    if (typeof v !== "string") return undefined;
    const m = v.trim().match(/^(-?[\d.]+)(px|rem|em)?$/);
    if (!m) return undefined;
    return m[2] === "rem" || m[2] === "em" ? parseFloat(m[1]) * 16 : parseFloat(m[1]);
};
// "4px 8px" -> [top, right, bottom, left]
function box(v) {
    if (v == null) return undefined;
    const parts = typeof v === "number" ? [v] : String(v).trim().split(/\s+/).map(px);
    if (parts.some(p => p === undefined)) return undefined;
    const [t, r = t, b = t, l = r] = parts;
    return [t, r, b, l];
}

function styleOf(type, p) {
    const s = p.style ?? {};
    const st = {};
    const color = C.parseColor?.(s.color);
    if (color) st.color = color;
    const bg = C.parseColor?.(s.background ?? s.backgroundColor);
    if (bg) st.bg = bg;
    const size = px(s.fontSize);
    if (size) st.size = size;
    const weight = BOLD.has(type) ? 700 : parseInt(s.fontWeight);
    if (weight) st.weight = weight;
    for (const [k, short] of [["padding", "p"], ["margin", "m"]]) {
        const b = box(s[k]) ?? [0, 0, 0, 0];
        let any = s[k] != null;
        for (const [i, side] of ["Top", "Right", "Bottom", "Left"].entries()) {
            const v = px(s[k + side]);
            if (v !== undefined) { b[i] = v; any = true; }
        }
        if (any) st[short] = b;
    }
    if (typeof s.zIndex === "number" && s.zIndex > 0) st.layer = s.zIndex;   // painted over later elements
    if (s.width === "100%") st.fullWidth = 1;
    else if (px(s.width) !== undefined) st.w = px(s.width);
    if (px(s.height) !== undefined) st.h = px(s.height);
    if (s.textAlign === "center") st.center = 1;
    const r = px(s.borderRadius);
    if (r) st.radius = r;
    const gap = px(s.gap);
    if (gap) st.gap = gap;
    if (s.textTransform === "uppercase") st.upper = 1;
    return st;
}

const clickFns = new Map();   // id -> handler, for the slot that registered it
let nextClick = 1;

function convert(node, out, clicks) {
    if (node == null || node === false || node === true) return;
    if (typeof node === "string" || typeof node === "number") { out.push({ t: "text", s: String(node) }); return; }
    if (Array.isArray(node)) { for (const n of node) convert(n, out, clicks); return; }
    if (typeof node !== "object") return;
    const p = node.props ?? {};
    if (typeof node.type === "function") { convert(node.type(p), out, clicks); return; }
    if (node.type === "svg" || node.type === "phoenix-icon") {
        const s = C.iconOf?.(node);
        if (s) out.push({ t: "text", s });
        return;
    }
    const type = String(node.type ?? "");
    const st = styleOf(type, p);
    const kids = [];
    convert(p.children, kids, clicks);
    let click = 0;
    if (typeof p.onClick === "function") {
        click = nextClick++;
        clickFns.set(click, p.onClick);
        clicks.push(click);
    }
    const inlineKids = kids.every(k => k.t === "text" || k.inline);
    if (INLINE.has(type) && !click && kids.every(k => k.t === "text")) {
        // One run of text, styled; nested runs keep their own style.
        const text = kids.map(k => k.s).join("");
        const nested = kids.some(k => k.st);
        if (!nested) { if (text) out.push(st.p || st.m || st.bg ? { t: "div", dir: "row", st, c: [{ t: "text", s: text }], inline: 1 } : { t: "text", s: text, st }); return; }
    }
    const s = p.style ?? {};
    const dir = s.display === "flex" ? (String(s.flexDirection ?? "row").startsWith("column") ? "col" : "row")
        : inlineKids ? "row" : "col";
    out.push({ t: "div", dir, st, click, c: kids, inline: INLINE.has(type) ? 1 : undefined });
}

// Renders a tree into the native description: one root node (a column) or null when empty.
export function describe(tree, clicks = []) {
    const out = [];
    try { convert(tree, out, clicks); } catch (e) { C.report?.("ui", e); return null; }
    if (!out.length) return null;
    return out.length === 1 && out[0].t === "div" ? out[0] : { t: "div", dir: "col", st: {}, c: out };
}

// slot -> { renderers: Set<() => tree>, last: string, clicks: number[] }
const slots = new Map();

export function addSlotRenderer(slot, fn) {
    if (!slots.has(slot)) slots.set(slot, { renderers: new Set(), last: "", clicks: [] });
    slots.get(slot).renderers.add(fn);
    schedule();
}
export function removeSlotRenderer(slot, fn) {
    slots.get(slot)?.renderers.delete(fn);
    schedule();
}

function renderSlot(name, s) {
    const clicks = [];
    const trees = [];
    for (const fn of s.renderers) {
        try { trees.push(fn()); } catch (e) { C.report?.("ui " + name, e); }
    }
    const d = describe(trees, clicks);
    const json = d ? JSON.stringify(d) : "";
    for (const id of s.clicks) clickFns.delete(id);
    s.clicks = clicks;
    if (json !== s.last) {
        s.last = json;
        N.uiSet?.(name, json);
    }
}

// Slots named at render time (one per message, ...): fn() -> Map<slot, () => tree>. A slot it no
// longer names is cleared.
const providers = new Map();   // fn -> Map<slot, { last, clicks }>
export function addSlotProvider(fn) { providers.set(fn, new Map()); schedule(); }
export function removeSlotProvider(fn) {
    const had = providers.get(fn);
    providers.delete(fn);
    for (const [name, s] of had ?? []) { for (const id of s.clicks) clickFns.delete(id); if (s.last) N.uiSet?.(name, ""); }
}

function renderProvider(fn, had) {
    let want;
    try { want = fn(); } catch (e) { C.report?.("ui slots", e); return; }
    for (const [name, s] of had) {
        if (want?.has(name)) continue;
        for (const id of s.clicks) clickFns.delete(id);
        if (s.last) N.uiSet?.(name, "");
        had.delete(name);
    }
    for (const [name, render] of want ?? []) {
        if (!had.has(name)) had.set(name, { renderers: new Set(), last: "", clicks: [] });
        const s = had.get(name);
        s.renderers = new Set([render]);
        renderSlot(name, s);
    }
}

export function renderAll() {
    for (const [name, s] of slots) renderSlot(name, s);
    for (const [fn, had] of providers) renderProvider(fn, had);
}

let timer = null;
function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = null; renderAll(); }, 250);
}

// From the native side: an element with onClick was clicked.
C.uiClick = (id, button) => {
    const fn = clickFns.get(+id);
    if (!fn) return;
    try {
        fn({ button: +button || 0, preventDefault() {}, stopPropagation() {}, currentTarget: null, target: null });
    } catch (e) { C.report?.("ui click", e); }
    schedule();
};

C.uiSchedule = schedule;
export { schedule };
setInterval(renderAll, 1000);
