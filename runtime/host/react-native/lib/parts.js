// Draws a text of plugins with its small pictures: { parts: ["12 ms ", { icon }, { image }], tip }
// (features/lib/text.js). lib/picture.js draws the icons.
//   words(answer)   the same as plain text, with the names of the icons, for VoiceOver and TalkBack
//   Parts           next to a name in a row
//   Renamed         in place of a name: the element Discord made for it, with other text
//   Inside          inside a line of text
import { Picture } from "./picture.js";
import { ui } from "./ui.js";

const LARGEST = 16;   // of a picture in a row, whatever a plugin asks for: rows have a fixed height

export const words = ({ parts, tip }) => {
    const out = parts.map(p => typeof p === "string" ? p : p.icon && p.icon.tip || "").concat(tip || "").join(" ");
    return out.replace(/\s+/g, " ").trim();
};

// token: Discord's name for the colour of the text around it, which an icon without a colour of its own takes.
function Small({ cinder, part: { icon, image }, token }) {
    const { h, RN, part } = ui(cinder);
    const plain = part("useToken")(token);
    if (icon) return h(Picture, { cinder, icon, size: Math.min(icon.size || LARGEST, LARGEST), plain });
    const scale = Math.min(1, LARGEST / Math.max(image.width, image.height, 1));
    const width = image.width * scale || LARGEST, height = image.height * scale || LARGEST;
    return h(RN.Image, { source: { uri: image.url }, resizeMode: "contain", style: { width, height, borderRadius: image.radius * scale } });
}

export function Parts({ cinder, answer, color = "text-subtle" }) {
    const { h, RN, part } = ui(cinder);
    const label = words(answer);
    // It shrinks together with the name, and leaves at least half of the row to it.
    return h(RN.View, { style: { flexDirection: "row", alignItems: "center", flexShrink: 1, maxWidth: "50%", gap: 2 }, accessibilityLabel: label || undefined },
        answer.parts.map((p, key) => typeof p !== "string" ? h(Small, { key, cinder, part: p, token: color })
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
        parts.map((p, key) => typeof p !== "string" ? h(Small, { key, cinder, part: p, token: element.props.color })
            : p.trim() ? React.cloneElement(element, { key, children: p.trim(), style }) : null));
}

export const Inside = ({ cinder, answer, token }) => answer.parts.map((p, key) => typeof p === "string" ? p : ui(cinder).h(Small, { key, cinder, part: p, token }));
