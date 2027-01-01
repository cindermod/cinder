// Plugin elements in Phoenix's own UI (Vencord's ServerListAPI, MessageAccessoriesAPI, ...).
//
// Phoenix has no DOM: a plugin's element tree (JSX through Cinder.h, so function components are
// already called) is turned into a small description that the native side builds GPUI elements
// from (ui/ui_inject.cpp) at a slot, e.g. "serverlist-above". Text and icons (<svg>, PhoenixIcon)
// become text runs, elements become boxes (a row when their children flow inline, a column when
// they stack), and a subset of CSS is kept: color, fontSize, fontWeight, padding, margin, width,
// textAlign, background, borderRadius, gap. onClick (left button), onContextMenu (right button),
// onMouseEnter and onMouseLeave work on any element.
//
// Slots are rendered again when something changes (any Flux event, at most every 250 ms, and once
// a second), and sent to the native side only when the description changed. A provider of many slots
// can say which events matter to it (addSlotProvider).

// Rendering, hover and click timers are the UI's, not a plugin's (cinder/timers).
import { graphemePrefix } from "cinder/graphemes";
import { setTimeout, setInterval, clearTimeout, clearInterval } from "cinder/timers";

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

// Every element of every slot comes through here again once a second, so what doesn't depend on it is made once.
const SIDES = [["padding", "p"], ["margin", "m"]].map(([all, short]) => ({ all, short, sides: ["Top", "Right", "Bottom", "Left"].map(side => all + side) }));
const MARGIN_CLASS = /\bvc-margin-(top|right|bottom|left)-(\d+)\b/g;
const JUSTIFY = { start: 0, end: 1, "flex-start": 2, left: 2, "flex-end": 3, right: 3, center: 4, stretch: 5, "space-between": 6, "space-evenly": 7, "space-around": 8 };
const ALIGN = { start: 0, end: 1, "flex-start": 2, "flex-end": 3, center: 4, baseline: 5, stretch: 6 };

function styleOf(type, p) {
    const s = p.style;
    if (!s && !p.className) return BOLD.has(type) ? { weight: 700 } : {};
    return readStyle(type, p, s ?? {});
}
function readStyle(type, p, s) {
    const st = {};
    const color = C.parseColor?.(s.color);
    if (color) st.color = color;
    const bg = C.parseColor?.(s.background ?? s.backgroundColor);
    if (bg) st.bg = bg;
    const size = px(s.fontSize);
    if (size) st.size = size;
    const weight = BOLD.has(type) ? 700 : parseInt(s.fontWeight);
    if (weight) st.weight = weight;
    for (let e = 0; e < 2; e++) {
        const { all, short, sides } = SIDES[e];
        let b = s[all] == null ? undefined : box(s[all]) ?? [0, 0, 0, 0];
        for (let i = 0; i < 4; i++) {
            const v = s[sides[i]] == null ? undefined : px(s[sides[i]]);
            if (v !== undefined) (b ??= [0, 0, 0, 0])[i] = v;
        }
        if (b) st[short] = b;
    }
    // Vencord's Margins classes (@components/margins)
    if (p.className) for (const m of String(p.className).matchAll(MARGIN_CLASS)) {
        st.m ??= [0, 0, 0, 0];
        st.m[["top", "right", "bottom", "left"].indexOf(m[1])] = +m[2];
    }
    if (typeof s.zIndex === "number" && s.zIndex > 0) st.layer = s.zIndex;   // painted over later elements
    if (s.width === "100%") st.fullWidth = 1;
    else if (px(s.width) !== undefined) st.w = px(s.width);
    if (px(s.height) !== undefined) st.h = px(s.height);
    if (px(s.maxHeight) !== undefined) st.maxh = px(s.maxHeight);
    else if (s.maxHeight === "100vh") st.fit = 1;   // a window: no higher than Discord's leaves room for
    // position: absolute|relative with top/right/bottom/left in px (others stay auto)
    if (s.position === "absolute" || s.position === "relative") {
        st.pos = s.position === "absolute" ? 1 : 0;
        const inset = ["top", "right", "bottom", "left"].map(k => px(s[k]) ?? null);
        if (inset.some(v => v !== null)) st.inset = inset;
    }
    const ov = s.overflowY ?? s.overflow;
    if (ov === "auto" || ov === "scroll") { st.scroll = 1; st.sid = scrollId(); }
    else if (ov === "hidden" || ov === "clip") st.clip = 1;
    if (s.textAlign === "center") st.center = 1;
    if (String(s.flexShrink) === "0") st.fixed = 1;   // keeps its size where there is too little room
    if (JUSTIFY[s.justifyContent] !== undefined) st.justify = JUSTIFY[s.justifyContent];
    if (ALIGN[s.alignItems] !== undefined) st.align = ALIGN[s.alignItems];
    const r = px(s.borderRadius);
    if (r) st.radius = r;
    const gap = px(s.gap);
    if (gap) st.gap = gap;
    if (s.textTransform === "uppercase") st.upper = 1;
    if (s.whiteSpace === "nowrap") st.nowrap = 1;
    return st;
}

const clickFns = new Map();   // id -> handler, for the slot that registered it
let nextClick = 1;
// Click ids stay the same from one render to the next for the same element (the slot's prefix and
// the element's place among its clickable ones): an unchanged slot then describes the same, is not
// sent to the native side again (no rebuild, no redraw), and an element Phoenix still shows from
// an earlier frame reports an id that is still registered.
const clickIds = new Map();   // "<prefix>#<n>" -> id
const clickKeys = new Map();  // id -> "<prefix>#<n>"
let clickSeq = 0;
function clickIdFor(key) {
    let id = clickIds.get(key);
    if (id === undefined) { id = nextClick++; clickIds.set(key, id); clickKeys.set(id, key); }
    return id;
}
function forgetClick(id) {
    clickFns.delete(id);
    const key = clickKeys.get(id);
    if (key !== undefined) { clickKeys.delete(id); clickIds.delete(key); }
}

// Text inputs: <input>/<textarea> become {t:"input"} nodes, each backed by a Phoenix text field
// kept by id. The id is the element's id or name, else its position in the slot's tree; the slot's
// epoch (new each time the slot is made) keeps a reopened modal from getting the old text back.
const inputFns = new Map();   // id -> onChange
// The list of clicks belongs to a single render. Keep its input IDs with it
// so disappearing fields cannot receive late events or retain old forms.
const inputsByRender = new WeakMap();
function forgetInputs(slot) {
    for (const id of inputsByRender.get(slot.clicks) ?? []) inputFns.delete(id);
}
let inputPrefix = "", inputSeq = 0, scrollSeq = 0, hoverSeq = 0;
// Hover: the native side reports the state it sees for each click id, so
// what is hovered is kept here under the element's place in its slot, and onMouseEnter/Leave only
// run when that changes.
const hovered = new Set();
const hoverFns = new Map();   // key -> the handlers from the latest render
// A slot's elements are gone (the slot was removed): none of them is hovered any more.
function forgetHovers(prefix) {
    for (const k of hoverFns.keys()) if (k.startsWith(prefix + "/")) { hoverFns.delete(k); hovered.delete(k); }
}
// Leaving the window in one jump sends no move event to see it by: while something is hovered,
// ask every 200 ms whether the pointer is still over one of Phoenix's windows. An unknown answer (undefined)
// is only that: ask again. A host that can never tell (null) isn't asked again: there the next mouse move
// in the window ends the hover.
let leaveTimer = null, neverTells = false;
function watchLeave() {
    if (leaveTimer || neverTells) return;
    leaveTimer = setInterval(() => {
        const inside = hovered.size ? N.pointerInside?.() : undefined;
        if (inside === null) neverTells = true;
        if (!hovered.size || neverTells) { clearInterval(leaveTimer); leaveTimer = null; return; }
        if (inside !== false) return;
        const keys = [...hovered];
        hovered.clear();
        N.hoverEnd?.();
        for (const k of keys) {
            const fns = hoverFns.get(k);
            try { if (fns?.leave) C.runAs(fns.owner, fns.leave, undefined, { preventDefault() {}, stopPropagation() {}, currentTarget: null, target: null }); }
            catch (e) { C.report?.("ui hover", e); }
        }
        schedule(true);
    }, 200);
}

// A scrolling box keeps its offset under an element id, so it needs one that stays the same from
// one render to the next: a short hash of the slot (prefix) and the box's place among the slot's
// scrolling boxes. Phoenix keeps ids of up to 23 bytes inline.
const scrollId = () => shortId("cs", scrollSeq++);
function shortId(kind, seq) {
    let h = 0x811c9dc5;
    for (let i = 0; i < inputPrefix.length; i++) h = Math.imul(h ^ inputPrefix.charCodeAt(i), 0x01000193);
    return kind + (h >>> 0).toString(36) + "-" + seq;
}
const TEXT_INPUTS = new Set(["text", "search", "url", "email", "number", "tel", "password", "datetime-local", "date", "time", ""]);

// A click belongs to its target object even when the list is reordered.
const clickRevisions = new WeakMap();
let nextRevision = 0;
export function clickRevision(target) {
    const current = clickRevisions.get(target);
    if (current !== undefined) return current;
    clickRevisions.set(target, ++nextRevision);
    return nextRevision;
}

// data-click-once, on a Delete button in a list: the second click of a double click comes after the
// list was drawn again, with the next row under the mouse. For as long as a double click may take
// (Windows' default), a button that was not there at the first click does nothing.
const DOUBLE_CLICK_MS = 500;
let lastOnce = { at: -Infinity, next: 0 };
function secondClick(id) {
    const now = Date.now(), since = now - lastOnce.at;
    if (since >= 0 && since < DOUBLE_CLICK_MS && id >= lastOnce.next) return true;
    lastOnce = { at: now, next: nextClick };
    return false;
}

// Mouse handlers on an element: an id the native side reports clicks (0 left, 2 right) and hovers
// (3 enter, 4 leave) with. "ptr": a pointer cursor and a click listener; "hv": a hover listener.
// The handlers run under the owner the element was described under (see owned()).
// hoverBackground (Cinder's own prop, for @components/Button): the background of a clickable element
// while it is hovered, as CSS's :hover would give it. Where the native side can (N.hoverEnd), it gets
// the colour up front ("hbg") and changes it itself; elsewhere the element is rendered again.
function handlers(p, clicks, target) {
    if (!p.onClick && !p.onContextMenu && !p.onMouseEnter && !p.onMouseLeave) return null;
    const fns = { click: p.onClick, menu: p.onContextMenu, enter: p.onMouseEnter, leave: p.onMouseLeave, owner: C.currentOwner(), current: target?.current, once: !!p["data-click-once"] };
    const ptr = typeof fns.click === "function" || typeof fns.menu === "function";
    fns.hoverBg = ptr ? C.parseColor?.(p.hoverBackground) || 0 : 0;
    const hv = typeof fns.enter === "function" || typeof fns.leave === "function" || !!fns.hoverBg;
    if (!ptr && !hv) return null;
    if (hv) { fns.hkey = inputPrefix + "/" + hoverSeq++; hoverFns.set(fns.hkey, fns); }
    // A reordering list can put a different action in the same position.
    // Opt in to fresh IDs for that layout. renderSlot retires the old IDs.
    const revision = p["data-click-revision"];
    const scope = target ? "@" + target.revision : "";
    const click = clickIdFor(inputPrefix + "#" + clickSeq++ + scope + (Number.isSafeInteger(revision) ? ":" + revision : ""));
    clickFns.set(click, fns);
    clicks.push(click);
    const own = { click, ptr: ptr ? 1 : 0, hv: hv ? 1 : undefined };
    if (N.hoverEnd) return { ...own, hbg: fns.hoverBg || undefined };
    return { ...own, bg: fns.hoverBg && hovered.has(fns.hkey) ? fns.hoverBg : 0 };
}

// What a screen reader is told about an element with a mouse handler: "al", its name (aria-label or title; without one the
// text in it counts), and whether it is a link. The native side makes everything else that is clicked a button, but for
// what is aria-hidden ("ah"): it is left out, and still works with the mouse.
function spoken(type, p, ptr) {
    if (!ptr) return null;
    if (p["aria-hidden"] === true || p["aria-hidden"] === "true") return { ah: 1 };
    const al = [p["aria-label"], p.title, type === "img" ? p.alt : ""].find(s => typeof s === "string" && s.trim());
    const link = p.role ? p.role === "link" : type === "a";
    // (never half of a character at the end: the native side would refuse the whole description)
    return { al: al && graphemePrefix(al.trim(), 200).replace(/[\ud800-\udbff]$/, ""), link: link ? 1 : undefined };
}

// Plain text runs (a string or number child, or an unstyled inline element holding only those),
// marked with a Symbol so the description sent to the native side stays the same. Icons are text
// runs too (their marker) but are not marked.
const PLAIN = Symbol("plain");

// A tree that belongs to a plugin, inside a slot that may hold several plugins' trees (the chat bar
// buttons, the accessories under a message): its components are called and its handlers run under
// that owner. A slot renderer's own tree is marked so by renderSlot.
const OWNED = Symbol("owned");
// A shared slot can give its buttons a target with a stable revision and a check for late clicks.
export const owned = (tree, owner, target) => ({ [OWNED]: true, owner: owner ?? null, tree, target });
const plainText = s => ({ t: "text", s, [PLAIN]: true });

// Adjacent plain runs as one: JSX splits "a {x} b" into several strings, and each run is its own
// box on the native side.
function mergeText(kids) {
    const out = [];
    for (const k of kids) {
        const last = out[out.length - 1];
        if (k[PLAIN] && last?.[PLAIN]) out[out.length - 1] = plainText(last.s + k.s);
        else out.push(k);
    }
    return out;
}

function convert(node, out, clicks, target) {
    if (node == null || node === false || node === true) return;
    if (typeof node === "string" || typeof node === "number") { out.push(plainText(String(node))); return; }
    if (Array.isArray(node)) { for (const n of node) convert(n, out, clicks, target); return; }
    if (typeof node !== "object") return;
    if (node[OWNED]) { C.runAs(node.owner, convert, undefined, node.tree, out, clicks, node.target ?? target); return; }
    const p = node.props ?? {};
    if (typeof node.type === "function") { convert(node.type(p), out, clicks, target); return; }
    if (node.type === "svg" || node.type === "phoenix-icon") {
        if (C.host?.full()) { const icon = iconNode(node); if (icon) out.push(icon); return; }
        const s = C.iconOf?.(node);
        if (s) out.push({ t: "text", s });
        return;
    }
    const type = String(node.type ?? "");
    if (type === "img") { convertImg(p, out, clicks, target); return; }
    if (type === "cinder-look") { convertLook(p, out, clicks, target); return; }
    if ((type === "input" && TEXT_INPUTS.has(String(p.type ?? ""))) || type === "textarea") {
        // The native field stays the same while its listener changes. Include
        // the slot epoch in events, even when reusing a settings field.
        const revised = Number.isSafeInteger(p.inputRevision) && typeof p.id === "string" && p.value != null;
        const id = inputPrefix + (revised ? p.inputRevision + ":" : "") + (p.id ?? p.name ?? "#" + inputSeq++);
        const fn = p.onChange ?? p.onInput;
        if (typeof fn === "function") {
            if (!inputsByRender.has(clicks)) inputsByRender.set(clicks, []);
            inputsByRender.get(clicks).push(id);
            inputFns.set(id, { fn, owner: C.currentOwner() });
        }
        const n = { t: "input", id, ph: String(p.placeholder ?? ""), st: styleOf(type, p) };
        if (type === "textarea") n.rows = Number(p.rows) >= 1 ? Math.min(Math.floor(p.rows), 15) : 3;
        if (revised) {
            const scope = inputPrefix.startsWith("setting:") ? inputPrefix.slice(0, inputPrefix.lastIndexOf("@")) : inputPrefix;
            n.field = scope + ":" + p.id;
        }
        const v = p.value ?? p.defaultValue;
        if (v != null) n.v = String(v);
        out.push(n);
        return;
    }
    const st = styleOf(type, p);
    let kids = [];
    convert(p.children, kids, clicks, target);
    if (!st.gap) kids = mergeText(kids);   // a gap would have separated the runs
    if (st.fit) giveWay(kids);
    const hd = handlers(p, clicks, target);
    const click = hd?.click ?? 0;
    if (hd?.bg) st.bg = hd.bg;
    const inlineKids = kids.every(k => k.t === "text" || k.inline);
    if (INLINE.has(type) && !click && kids.every(k => k.t === "text" && !k.icon)) {
        // One run of text, styled; nested runs keep their own style.
        const text = kids.map(k => k.s).join("");
        const nested = kids.some(k => k.st);
        if (!nested) {
            if (!text) return;
            if (st.p || st.m || st.bg) out.push({ t: "div", dir: "row", st, c: [{ t: "text", s: text }], inline: 1 });
            else if (!Object.keys(st).length && kids.every(k => k[PLAIN])) out.push(plainText(text));
            else out.push({ t: "text", s: text, st });
            return;
        }
    }
    const s = p.style ?? {};
    // A block holding only plain text (Vencord's <p>, Forms.FormText, a settings component's
    // explanation, ...) is a column: there the text takes the box's width and wraps. In a row, a run
    // keeps the width of its one line and runs past the edge of a narrower box (a settings modal).
    // Boxes that size or place their content (a fixed size, alignment, centring) or keep text on one
    // line stay rows.
    const textBlock = !INLINE.has(type) && (!s.display || s.display === "block") && kids.length === 1 && kids[0][PLAIN] &&
        st.w === undefined && st.h === undefined && st.align === undefined && st.justify === undefined && !st.center &&
        !/^(nowrap|pre)$/.test(String(s.whiteSpace ?? ""));
    // Inline children as wide as the box (inline-block, width 100%: ServerListIndicators' two counts) each take a line.
    const ownLines = kids.length > 1 && kids.some(k => k.st?.fullWidth);
    const dir = s.display === "flex" ? (String(s.flexDirection ?? "row").startsWith("column") ? "col" : "row")
        : inlineKids && !textBlock && !ownLines ? "row" : "col";
    out.push({ t: "div", dir, st, click, ptr: hd?.ptr, hv: hd?.hv, hbg: hd?.hbg, ...spoken(type, p, hd?.ptr), c: kids, inline: INLINE.has(type) ? 1 : undefined });
}

// What gives way in a plugin's window that Discord's window is too low for (ModalRoot): its scrolling boxes (ModalContent),
// and each column around one (a <form> with ModalContent and ModalFooter). Phoenix lets a scrolling box shrink down to
// nothing and others only to what is in them, so such a column scrolls too: it shrinks, the box in it gets less room, and
// what still doesn't fit can be scrolled to. Rows stay as they are (they centre what is in them, so its top could not be
// reached): then the window itself scrolls. Returns whether there is a scrolling box in kids.
const LEAST = 36;   // px such a box keeps: a line of text in ModalContent
function giveWay(kids) {
    let found = false;
    for (const k of kids) {
        if (k.t !== "div" || k.st.pos === 1) continue;
        if (!k.st.scroll) {
            if (k.dir !== "col" || !giveWay(k.c)) continue;
            k.st.scroll = 1;
            k.st.sid = scrollId();
            delete k.st.clip;
        }
        if (k.c.length) k.st.minh = Math.min(LEAST, k.st.h ?? LEAST, k.st.maxh ?? LEAST);
        found = true;
    }
    return found;
}

// An icon for a host that draws elements itself (cinder.js hostFull): a text of its label ("" without one)
// with { name } of Discord's icon, or { svg }, its source. color 0xRRGGBBAA, none: that of the text around
// it. Phoenix gets a marker inside a text instead (C.iconOf).
function iconNode(node) {
    const p = node.props ?? {};
    const own = node.type === "svg";
    const icon = {
        name: !own && /^[A-Za-z0-9]+$/.test(p.name ?? "") ? p.name : undefined, svg: own ? C.iconSvg(node) : undefined,
        color: C.parseColor(own ? p.fill ?? p.color : p.color) || undefined,
        size: Math.max(px(p.width) ?? 0, px(p.height) ?? 0, px(p.size) ?? 0) || undefined,
    };
    const label = p["aria-hidden"] !== true && p["aria-hidden"] !== "true" && typeof p["aria-label"] === "string" ? p["aria-label"] : "";
    return icon.name || icon.svg ? { t: "text", s: label, icon } : null;
}

// <img>: a box of the image's size holding the image's marker (tiny text at its top-left, where
// Cinder paints the picture; core/inline_icons.cpp). Without a size it is 32 x 32. The picture is always painted in its
// full size, so its box keeps that size too ("fixed"): Phoenix would shrink a box that only holds tiny text when a list or a
// window has too little room, and what comes after it would lie on the picture.
function convertImg(p, out, clicks, target) {
    const s = p.style ?? {};
    const num = v => typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?(px)?$/.test(v.trim()) ? parseFloat(v) : undefined;
    const w = num(s.width) ?? num(p.width) ?? num(s.height) ?? num(p.height) ?? 32;
    const h = num(s.height) ?? num(p.height) ?? w;
    const br = s.borderRadius;
    const radius = typeof br === "string" && br.trim().endsWith("%") ? Math.min(w, h) * Math.min(parseFloat(br), 50) / 100 : num(br) ?? 0;
    const src = typeof p.src === "string" ? p.src : "";
    const draws = C.host?.full();   // then the host gets the address instead of a marker
    const m = src && !draws ? N.imageMarker?.(src, w, h, radius) ?? "" : "";
    const st = { ...styleOf("img", p), w, h, fixed: 1 };
    delete st.fullWidth;
    const hd = handlers(p, clicks, target);
    if (p.onClick) st.pointer = 1;
    out.push({ t: "div", dir: "col", st, click: hd?.click ?? 0, ptr: hd?.ptr, hv: hd?.hv, ...spoken("img", p, hd?.ptr), c: m ? [{ t: "text", s: m, st: { size: 2 } }] : [],
        img: draws && /^(https:|data:image\/)/.test(src) ? src : undefined });
}

// <cinder-look look={..}>, of @components/UserLook: a person's avatar or name as Discord's own element, which moves
// (ui/user_look.cpp). Its children are Cinder's own still look, for every build and host that has no such element.
// Discord keeps which frame a moving picture is at under the id. So an id stands for exactly what is shown (a number that
// is never used again, not a hash that two can share): somebody else in the same place, another avatar or another size
// is another id, and each keeps its motion when a list grows or is sorted.
const looks = new Map();   // slot and look -> its number; the ones used last
const LOOKS_MOST = 4096;
let lookNext = Date.now(), lookTimes = new Map();   // from the clock: not the numbers of before Cinder's code was loaded again
function lookId(look) {
    const key = inputPrefix + "\n" + JSON.stringify(look), number = looks.get(key) ?? (lookNext++).toString(36);
    looks.delete(key);
    looks.set(key, number);
    if (looks.size > LOOKS_MOST) looks.delete(looks.keys().next().value);
    const times = lookTimes.get(number) ?? 0;   // the same person twice
    lookTimes.set(number, times + 1);
    return `cl${number}-${times.toString(36)}`;
}
const NAME_LINES = { 14: 18, 16: 20, 18: 22, 20: 24, 24: 32 };   // Discord's own line heights for names
function convertLook(p, out, clicks, target) {
    const st = styleOf("div", p), c = [];
    convert(p.children, c, clicks, target);
    if (C.host?.full()) { out.push({ t: "div", dir: "col", st, c }); return; }
    const look = p.look.k === "name" ? { ...p.look, size: st.size ?? 16, line: NAME_LINES[st.size ?? 16] ?? Math.ceil((st.size ?? 16) * 1.25), weight: st.weight } : p.look;
    out.push({ ...look, t: "look", id: lookId(look), dir: "col", st, c });
}

// Renders a tree into the native description: one root node (a column) or null when empty.
export function describe(tree, clicks = [], prefix = "") {
    const out = [];
    inputPrefix = prefix;
    inputSeq = 0;
    scrollSeq = 0;
    lookTimes = new Map();
    hoverSeq = 0;
    clickSeq = 0;
    try { convert(tree, out, clicks); } catch (e) { C.report?.("ui", e); return null; }
    // Elements gone from this slot are not hovered any more (React gives an unmounted element no
    // onMouseLeave either); forget them so one rendered there later starts unhovered.
    for (const k of hoverFns.keys()) {
        if (k.startsWith(prefix + "/") && +k.slice(prefix.length + 1) >= hoverSeq) { hoverFns.delete(k); hovered.delete(k); }
    }
    if (!out.length) return null;
    return out.length === 1 && out[0].t === "div" ? out[0] : { t: "div", dir: "col", st: {}, c: out };
}

// slot -> { renderers: Set<() => tree>, last: string, clicks: number[], epoch: number }
const slots = new Map();
let epochs = 0;

// Right-clicks on Phoenix's own elements: addElementContextMenu("account-panel", e => ...) gets a
// right-click on the account panel (bottom left) as an event, where Vencord patches in
// onContextMenu; ContextMenuApi.openContextMenu(e, ...) in it opens a menu there. The click ids are
// ui/ui_inject.cpp's kElementIdBase + the site's index.
const ELEMENT_IDS = { "account-panel": 0x7fff0001 };
const elementMenus = new Map();   // name -> Set of handlers
export function addElementContextMenu(name, fn) {
    const id = ELEMENT_IDS[name];
    if (id === undefined) throw new Error(`Cinder has no element "${name}" (known: ${Object.keys(ELEMENT_IDS).join(", ")})`);
    if (!elementMenus.has(name)) {
        elementMenus.set(name, new Set());
        clickFns.set(id, { menu: e => { for (const f of [...elementMenus.get(name) ?? []]) C.callOwned(f, undefined, e); } });
        N.uiSet?.(`${name}:context`, "{}");
    }
    elementMenus.get(name).add(C.claim(fn));
}
export function removeElementContextMenu(name, fn) {
    const set = elementMenus.get(name);
    if (!set?.delete(fn) || set.size) return;
    elementMenus.delete(name);
    clickFns.delete(ELEMENT_IDS[name]);
    N.uiSet?.(`${name}:context`, "");
}

export function addSlotRenderer(slot, fn) {
    if (!slots.has(slot)) slots.set(slot, { renderers: new Set(), last: "", clicks: [], epoch: ++epochs });
    slots.get(slot).renderers.add(C.claim(fn));   // renders under the owner that added it
    schedule();
}
export function removeSlotRenderer(slot, fn) {
    const s = slots.get(slot);
    if (!s) return;
    s.renderers.delete(fn);
    if (!s.renderers.size) {
        // Forget the slot: its clicks and inputs go, and a later slot of this name starts fresh.
        for (const id of s.clicks) forgetClick(id);
        const prefix = prefixOf(slot, s);
        forgetInputs(s);
        C.dropHookScope(prefix);
        forgetHovers(prefix);
        if (s.last) N.uiSet?.(slot, "");
        slots.delete(slot);
    }
    schedule();
}

// A plugin's window, and its components among its settings (Cinder shows those in a window).
const IN_A_WINDOW = /^(modal|setting):/;
const prefixOf = (name, s) => name + "@" + (s.epoch ?? 0) + ":";

function renderSlot(name, s) {
    const clicks = [];
    const prefix = prefixOf(name, s);
    const d = C.withHooks(prefix, () => {
        const trees = [];
        for (const fn of s.renderers) {
            try { trees.push(owned(C.callOwned(fn), C.ownerOf(fn))); } catch (e) { C.report?.("ui " + name, e); }
        }
        forgetInputs(s);
        return describe(trees, clicks, prefix);
    });
    // Discord's window layer has no text colour of its own: a text without one is black there, in the dark theme too.
    const text = d && IN_A_WINDOW.test(name) ? C.themeColor?.("--text-default") : null;
    if (text) d.st.color ??= text;
    const json = d ? JSON.stringify(d) : "";
    const now = new Set(clicks);
    for (const id of s.clicks) if (!now.has(id)) forgetClick(id);
    s.clicks = clicks;
    if (json !== s.last) {
        s.last = json;
        N.uiSet?.(name, json);
    }
}

C.removed?.add((name, replacing) => {
    clearSettings(name, replacing);
    for (const [slot, s] of [...slots]) for (const fn of [...s.renderers]) if (C.isOf(fn, name)) removeSlotRenderer(slot, fn);
    for (const fn of [...providers.keys()]) if (C.isOf(fn, name)) removeSlotProvider(fn);
    for (const [element, set] of [...elementMenus]) for (const fn of [...set]) if (C.isOf(fn, name)) removeElementContextMenu(element, fn);
});

// Slots named at render time (one per message, ...): fn() -> Map<slot, () => tree>. A slot it no
// longer names is cleared.
// changes(type, d): whether this event of Discord's can change what the provider shows. Without it every event
// can. The pass once a second and every other request to draw again ask fn whatever it says.
const providers = new Map();   // fn -> { had: Map<slot, { last, clicks }>, changes, due }
export function addSlotProvider(fn, changes) { providers.set(C.claim(fn), { had: new Map(), changes, due: true }); schedule(); }
export function removeSlotProvider(fn) {
    const had = providers.get(fn)?.had;
    providers.delete(fn);
    for (const [name, s] of had ?? []) { forgetInputs(s); for (const id of s.clicks) forgetClick(id); C.dropHookScope(prefixOf(name, s)); forgetHovers(prefixOf(name, s)); if (s.last) N.uiSet?.(name, ""); }
}

function renderProvider(fn, had) {
    let want;
    try { want = C.callOwned(fn); } catch (e) { C.report?.("ui slots", e); return; }
    for (const [name, s] of had) {
        if (want?.has(name)) continue;
        forgetInputs(s);
        for (const id of s.clicks) forgetClick(id);
        C.dropHookScope(prefixOf(name, s));
        forgetHovers(prefixOf(name, s));
        if (s.last) N.uiSet?.(name, "");
        had.delete(name);
    }
    for (const [name, render] of want ?? []) {
        C.claim(render, C.ownerOf(fn));   // a slot's renderer is the provider's owner's
        if (!had.has(name)) had.set(name, { renderers: new Set(), last: "", clicks: [] });
        const s = had.get(name);
        s.renderers = new Set([render]);
        renderSlot(name, s);
    }
}

// onlyDue: without the providers nothing has happened for.
export function renderAll(onlyDue) {
    typed = false;
    for (const [name, s] of slots) renderSlot(name, s);
    for (const [fn, p] of providers) {
        if (onlyDue === true && !p.due) continue;
        p.due = false;
        renderProvider(fn, p.had);
    }
}

// Renders again at most every 250 ms; soon (after a click, typing or a state change) sooner.
// type, d: the event of Discord's it is for, if it is for one.
let timer = null, timerSoon = false;
function schedule(soon, type, d) {
    for (const p of providers.values()) p.due ||= type === undefined || !p.changes || p.changes(type, d);
    if (timer && (timerSoon || !soon)) return;
    if (timer) clearTimeout(timer);
    timerSoon = !!soon;
    timer = setTimeout(() => { timer = null; renderAll(true); }, soon ? 16 : 250);
}

// Text typed since the last render: a click's handler still has the state from before it (React renders in between). So
// the trees are made anew first, and the handler is the new one, if the element is still the same one in the same
// place: a list that the text filters can have another row there by now, and the one that was clicked is meant.
let typed = false;
function afterTyping(id) {
    const seen = clickFns.get(id);
    if (!typed) return seen;
    const all = () => [...slots.values(), ...[...providers.values()].flatMap(p => [...p.had.values()])];
    const slot = all().find(s => s.clicks.includes(id));
    if (!slot) return seen;
    const find = n => n?.click === id ? n : (n?.c ?? []).reduce((got, kid) => got ?? find(kid), undefined);
    const look = () => slot.last && JSON.stringify([slot.clicks, find(JSON.parse(slot.last))]);
    const before = look();
    clearTimeout(timer);
    timer = null;
    renderAll(true);
    return look() === before ? clickFns.get(id) : seen;
}

// What is drawn in a window ends at its edges, on Linux the layers in it too (ui/native_page.cpp InLayer): where the element
// under the mouse is in there, for a Tooltip to stay inside ([from the left edge, its width, to the right edge]).
const IN_WINDOW = /^(modal|setting|import|credit):/;
const hoverRoom = (id, h) => IN_WINDOW.test(h.hkey ?? "") ? N.hoverRoom?.(+id) : undefined;
// From the native side: an element with onClick was clicked.
// button: 0 left, 2 any other (right), 3 the pointer came in, 4 it left. As in the browser, onClick
// is the left button only and a right-click goes to onContextMenu.
// mods: the keys held during a press (1 ctrl, 2 shift, 4 alt, 8 the Windows key), none on macOS.
C.uiClick = (id, button, mods = 0) => {
    const h = +button === 0 || +button === 2 ? afterTyping(+id) : clickFns.get(+id);
    if ((+button === 3 || +button === 4) && h?.hkey) {
        if ((+button === 3) === hovered.has(h.hkey)) return;   // no change
        if (+button === 3) { hovered.add(h.hkey); watchLeave(); } else hovered.delete(h.hkey);
    }
    const fn = ({ 0: h?.click, 2: h?.menu, 3: h?.enter, 4: h?.leave })[+button];
    if (!fn) {
        if (h?.hoverBg && +button >= 3 && !N.hoverEnd) schedule(true);
        return;
    }
    try {
        if ((+button === 0 || +button === 2) && h.current && !h.current()) return schedule(true);
        if (+button === 0 && h.once && secondClick(+id)) return;
        C.runAs(h.owner, fn, undefined, {
            button: +button === 2 ? 2 : 0, ctrlKey: !!(mods & 1), shiftKey: !!(mods & 2), altKey: !!(mods & 4), metaKey: !!(mods & 8),
            preventDefault() {}, stopPropagation() {}, currentTarget: null, target: null,
            ...(+button === 3 && { room: hoverRoom(id, h) }),
        });
    } catch (e) { C.report?.("ui click", e); }
    schedule(true);
};

// From the native side: text typed into an input. React-style handlers get an event; Cinder's
// TextInput passes the value on (see @webpack/common).
C.uiInput = (id, text) => {
    const input = inputFns.get(id);
    if (!input) return;
    const target = { value: text };
    typed = true;
    try {
        C.runAs(input.owner, input.fn, undefined, { target, currentTarget: target, type: "change", preventDefault() {}, stopPropagation() {} });
    } catch (e) { C.report?.("ui input", e); }
    schedule(true);
};

// COMPONENT settings (Vencord's OptionType.COMPONENT) on Cinder's settings page: while a plugin's
// settings are open there, each component is rendered into slot "setting:<plugin>:<key>"
// (ui/native_page.cpp draws it after the plugin's other settings). Props as Vencord gives them.
// Group the slots by plugin. A replacement can have different keys or no components at all.
const settingRenderers = new Map();   // open plugin -> (slot -> fn)
function clearSettings(name, keepOpen = false) {
    const current = settingRenderers.get(name);
    if (!current) return;
    // A replacement keeps the page open, never the previous version's renderers or clicks.
    if (keepOpen) settingRenderers.set(name, new Map());
    else settingRenderers.delete(name);
    for (const [slot, fn] of current) removeSlotRenderer(slot, fn);
}
C.refreshSettingComponents = name => {
    if (!settingRenderers.has(name)) return;
    try { C.settingsExpanded(name, true); } catch (e) { C.report?.("refresh settings components", e); }
};
C.settingsExpanded = (name, open) => {
    clearSettings(name);
    if (!open) return;
    const stub = C.isOptionStub?.(name);
    const plugin = [...(C.plugins ?? [])].find(p => p.name === name);
    if (!plugin && !stub) return;   // an open request queued before removal
    const current = new Map();
    settingRenderers.set(name, current);
    if (stub) return;
    C.refreshHidden?.(plugin?.settings);   // a setting may have been changed from elsewhere
    for (const [key, def] of Object.entries(plugin?.settings?.def ?? {})) {
        if (def?.type !== C.OptionType?.COMPONENT || typeof def.component !== "function") continue;
        const slot = `setting:${name}:${key}`;
        const fn = () => C.h(def.component, {
            setValue: v => { plugin.settings.store[key] = v; },
            setError() { },
            option: def,
            pluginSettings: plugin.settings.store,
            id: key,
            plugin,
        });
        current.set(slot, fn);
        // No plugin's: the settings page works while the plugin is off, when a timer of the
        // plugin's (a debounced save) would not be set.
        addSlotRenderer(slot, C.unowned(fn));
    }
};

C.uiSchedule = schedule;
export { schedule };
setInterval(renderAll, 1000);
