// Draws what a plugin made of elements (cinder/ui.js describe) with React Native:
//   { t: "text", s, st }    { t: "text", parts, st }    (parts: features/lib/text.js)    { t: "text", s: label, icon }
//   { t: "input", id, ph, v, st }    { t: "div", dir, st, c, click, img }
// st holds numbers of a desktop layout. On a phone nothing is wider than the screen, and Discord's own text
// styles and colours are used where the numbers mean one of those.
import { hex, shade, textColor } from "./colors.js";
import { Picture } from "./picture.js";
import { ui } from "./ui.js";

const PLAIN = new Set(["313338ff"]);   // --background-primary: the sheet itself
const PANEL = new Set(["2b2d31ff", "232428ff", "1e1f22ff"]);

const JUSTIFY = ["flex-start", "flex-end", "flex-start", "flex-end", "center", "center", "space-between", "space-evenly", "space-around"];
const ALIGN = ["flex-start", "flex-end", "flex-start", "flex-end", "center", "baseline", "stretch"];
const size = n => n >= 16 ? n >= 19 ? "lg" : "md" : n >= 14 ? "sm" : "xs";
const weight = n => n >= 600 ? "semibold" : n >= 500 ? "medium" : "normal";

const boxStyle = (st, panel) => {
    const out = {};
    for (const [short, name] of [["p", "padding"], ["m", "margin"]]) if (st[short])
        ["Top", "Right", "Bottom", "Left"].forEach((side, i) => { out[name + side] = Math.min(st[short][i], 24); });
    if (st.bg && !PLAIN.has(hex(st.bg))) { if (PANEL.has(hex(st.bg))) Object.assign(out, panel); else out.backgroundColor = `#${hex(st.bg)}`; }
    if (st.fullWidth) out.width = "100%"; else if (st.w) out.width = st.w;
    if (st.w || st.fullWidth) out.maxWidth = "100%";
    // A box that scrolls on desktop is as high as what is in it: here the sheet scrolls.
    if (st.h && !st.scroll) out.height = st.h;
    if (st.radius) out.borderRadius = st.radius;
    if (st.gap) out.gap = st.gap;
    if (st.clip) out.overflow = "hidden";
    if (st.justify !== undefined) out.justifyContent = JUSTIFY[st.justify];
    if (st.align !== undefined) out.alignItems = ALIGN[st.align]; else if (st.center) out.alignItems = "center";
    if (st.layer) out.zIndex = st.layer;
    if (st.pos === 1) out.position = "absolute";
    if (st.inset) ["top", "right", "bottom", "left"].forEach((side, i) => { if (st.inset[i] !== null) out[side] = st.inset[i]; });
    return out;
};

// What a text field shows is the user's. A value from the plugin counts only when it is a new one.
function Field({ cinder, node, typed }) {
    const { h, part, React } = ui(cinder);
    const [text, setText] = React.useState(node.v || "");
    const last = React.useRef(node.v);
    React.useEffect(() => {
        if (node.v === undefined || node.v === last.current) return;
        last.current = node.v;
        setText(node.v);
    }, [node.v]);
    return h(part("TextInput"), { value: text, placeholder: node.ph, onChange(v) { v = String(v); last.current = v; setText(v); typed(node.id, v); } });
}

// on: { tapped(id), held(id), typed(id, text) }; panel: the style of a box with a darker background.
export function Tree({ cinder, node, on, panel }) {
    const { h, part, RN, Boundary } = ui(cinder);
    const Text = part("Text"), Pressable = part("PressableOpacity");
    const picture = (uri, { width, height, radius }, key) => h(RN.Image, { key, source: { uri }, resizeMode: "contain", style: { width, height, maxWidth: "100%", borderRadius: radius } });
    const small = (icon, font, key, or) => h(Picture, { cinder, icon, key, or, size: icon.size || font.size || 16, plain: font.color && shade(cinder, font.color) });
    // Text styles go down to the text inside, as in CSS.
    const draw = (n, font, key) => {
        const st = n.st || {};
        font = Object.assign({}, font);
        for (const k of ["color", "size", "weight", "upper", "center"]) if (st[k]) font[k] = st[k];
        if (n.t === "text") {
            const token = font.color === undefined ? "text-default" : textColor(font.color);
            const style = [font.center && { textAlign: "center" }, !token && { color: `#${hex(font.color)}` }, n.shrink && { flexShrink: 1 }].filter(Boolean);
            if (n.icon) return h(Boundary, { key }, small(n.icon, font, undefined, n.s ? draw({ t: "text", s: n.s }, font) : null));
            if (n.parts) return h(RN.View, { key, style: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 } }, n.parts.map((p, i) =>
                typeof p === "string" ? draw({ t: "text", s: p }, font, i) : p.image ? picture(p.image.url, p.image, i) : small(p.icon, font, i)));
            return h(Text, { key, variant: `body-${size(font.size || 16)}/${weight(font.weight || 400)}`, color: token, style }, font.upper ? n.s.toUpperCase() : n.s);
        }
        if (n.t === "input") return h(Boundary, { key: n.id }, h(RN.View, { style: { alignSelf: "stretch", flexGrow: 1 } }, h(Field, { cinder, node: n, typed: on.typed })));
        if (n.t !== "div") return null;
        const style = boxStyle(st, panel);
        if (n.img) return h(Pressable, { key, disabled: !n.click, onPress: () => on.tapped(n.click) },
            picture(n.img, { width: st.w, height: st.h, radius: st.radius }));
        const row = n.dir === "row";
        style.flexDirection = row ? "row" : "column";
        // What doesn't fit next to each other goes below, unless it is spread over the row on purpose.
        if (row && st.justify !== 6) style.flexWrap = "wrap";
        if (row && !style.alignItems) style.alignItems = "center";
        const children = (n.c || []).map((c, i) => draw(row && c.t === "text" ? Object.assign({ shrink: true }, c) : c, font, i));
        return n.click ? h(Pressable, { key, style, accessibilityRole: "button", onPress: () => on.tapped(n.click), onLongPress: () => on.held(n.click) }, children)
            : h(RN.View, { key, style }, children);
    };
    return draw(node, {}, "root");
}
