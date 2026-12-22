// Draws a text of plugins with its small pictures: { parts: ["12 ms ", { icon }, { image }], tip }
// (features/lib/text.js).
//   words(answer)   the same as plain text, with the names of the icons, for VoiceOver and TalkBack
//   Parts           next to a name in a row
//   Renamed         in place of a name: the element Discord made for it, with other text
//   Inside          inside a line of text
import { ui } from "./ui.js";

const LARGEST = 16;   // of a picture in a row, whatever a plugin asks for: rows have a fixed height

export const words = ({ parts, tip }) => {
    const out = parts.map(p => typeof p === "string" ? p : p.icon && p.icon.tip || "").concat(tip || "").join(" ");
    return out.replace(/\s+/g, " ").trim();
};
const hex = n => `#${(n >>> 0).toString(16).padStart(8, "0")}`;

// The source of an icon a plugin drew is a mask: every painted part is #000 and gets one colour. Reading one
// takes longer than drawing it, and every row of a list has the same few.
const read = new Map();
function svg(cinder, xml, color) {
    const lib = cinder.library(e => cinder.own(e, "SvgXml") && cinder.own(e, "Path"));
    if (!lib) return undefined;   // Discord hasn't used it yet
    const key = `${color} ${xml}`;
    if (!read.has(key)) {
        const text = xml.split(/(<mask[\s\S]*?<\/mask>)/).map((s, i) => i % 2 ? s : s.replace(/(fill|stroke)="#000"/g, `$1="${color}"`)).join("")
            .replace(/^<svg(?![^>]*\sfill=)/, `<svg fill="${color}"`);
        if (read.size >= 200) read.clear();
        read.set(key, lib.SvgAst && lib.parse ? { ast: lib.parse(text) } : { xml: text });
    }
    const { ast, xml: text } = read.get(key);
    return ast ? [lib.SvgAst, { ast }] : [lib.SvgXml, { xml: text }];
}

// token: Discord's name for the colour of the text around it.
function Picture({ cinder, part: { icon, image }, token }) {
    const { h, RN, part, icon: named } = ui(cinder);
    const around = part("useToken")(token);
    if (image) {
        const scale = Math.min(1, LARGEST / Math.max(image.width, image.height, 1));
        const width = image.width * scale || LARGEST, height = image.height * scale || LARGEST;
        return h(RN.Image, { source: { uri: image.url }, resizeMode: "contain", style: { width, height, borderRadius: image.radius * scale } });
    }
    const size = Math.min(icon.size || LARGEST, LARGEST);
    if (icon.path) {
        const Icon = named((/([A-Za-z0-9]+?)(Icon)?\.svg$/.exec(icon.path) || [])[1]);
        return Icon ? h(Icon, { size: "custom", color: icon.color ? hex(icon.color).slice(0, 7) : token, style: { width: size, height: size } }) : null;
    }
    // #rrggbbaa is right for a view, but not everything that draws an SVG knows it.
    const [Svg, props] = svg(cinder, icon.svg, icon.color ? hex(icon.color).slice(0, 7) : around || "#808080") || [];
    return Svg ? h(Svg, Object.assign({ width: size, height: size }, props)) : null;
}

export function Parts({ cinder, answer, color = "text-subtle" }) {
    const { h, RN, part } = ui(cinder);
    const label = words(answer);
    // It shrinks together with the name, and leaves at least half of the row to it.
    return h(RN.View, { style: { flexDirection: "row", alignItems: "center", flexShrink: 1, maxWidth: "50%", gap: 2 }, accessibilityLabel: label || undefined },
        answer.parts.map((p, key) => typeof p !== "string" ? h(Picture, { key, cinder, part: p, token: color })
            : p.trim() ? h(part("Text"), { key, variant: "body-xs/medium", color, lineClamp: 1, style: { flexShrink: 1 } }, p.trim()) : null));
}

export function Renamed({ cinder, answer, element }) {
    const { h, RN, React } = ui(cinder);
    const { parts } = answer;
    if (parts.every(p => typeof p === "string")) return React.cloneElement(element, { children: parts.join("") });
    // The place of Discord's text goes to a row, in which the text only takes what it needs.
    const before = RN.StyleSheet.flatten(element.props.style) || {};
    const place = { flexDirection: "row", alignItems: "center", gap: 4 };
    for (const k of ["flex", "flexGrow", "flexShrink", "opacity"]) if (before[k] !== undefined) place[k] = before[k];
    const style = [element.props.style, { flex: 0, flexGrow: 0, flexShrink: 1, flexBasis: "auto", opacity: 1 }];
    return h(RN.View, { style: place },
        parts.map((p, key) => typeof p !== "string" ? h(Picture, { key, cinder, part: p, token: element.props.color })
            : p.trim() ? React.cloneElement(element, { key, children: p.trim(), style }) : null));
}

export const Inside = ({ cinder, answer, token }) => answer.parts.map((p, key) => typeof p === "string" ? p : ui(cinder).h(Picture, { key, cinder, part: p, token }));
