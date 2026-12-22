// A small icon of a plugin (features/lib/text.js): one of Discord's by name, or drawn from its source.
import { ui } from "./ui.js";

const PLAIN = 0xb5bac1ff;   // the grey that icons have on desktop: here the grey of the theme
const hex = n => `#${(n >>> 0).toString(16).padStart(8, "0")}`;

// size in points; plain: the colour of an icon without one of its own; or: what to draw when neither is possible
export function Picture({ cinder, icon, size, plain, or = null }) {
    const { h, SvgXml, icon: named } = ui(cinder);
    const color = icon.color && icon.color >>> 0 !== PLAIN ? hex(icon.color) : plain;
    const Icon = named(/([A-Za-z0-9]+?)(Icon)?\.svg$/.exec(icon.path || "")?.[1]);
    if (Icon) return h(Icon, Object.assign({ size: size > 20 ? "md" : "sm" }, color ? { color } : null));
    if (icon.svg && SvgXml) return h(SvgXml, { xml: icon.svg, width: size, height: size, color: color || hex(PLAIN) });
    return or;
}
