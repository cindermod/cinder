// Icons of plugins: one of Discord's by name, or one that the plugin draws itself, as SVG text. In rows and
// in the message box they come with features/lib/text.js ({ path, svg, color }), in elements and menus with
// cinder/ui.js and cinder.js ({ name, svg, color }).
import { hex, shade } from "./colors.js";
import { ui } from "./ui.js";

const GREY = "b5bac1ff";   // the grey that icons have on desktop: here the grey of the theme
const SIZES = { xxs: 12, xs: 16, sm: 18, md: 24, lg: 32 };   // Discord's names for the sizes of icons

// In SVG text from the runtime every colour is "#000", which stands for the colour of the icon. A mask keeps
// its own: black hides there. What names no colour at all would be drawn black, so the icon itself names
// one, unless it says "none", as an icon of outlines does.
export const tint = (svg, color) => svg.split(/(<mask[\s\S]*?<\/mask>)/).map((part, i) => i % 2 ? part : part.replace(/\b(fill|stroke)="#000"/g, `$1="${color}"`)).join("")
    .replace(/^<svg(?![^>]*\sfill=)/, `<svg fill="${color}"`);

const drawn = new Map();   // SVG text -> its component, always the same one for React
// The component of an icon that a plugin draws. It takes size (Discord's names, or a number) and color (a token
// of Discord's or a colour), as the ones Discord has. undefined when this Discord can't draw SVG.
export function drawnIcon(cinder, svg) {
    const { h, part, SvgXml, useToken } = ui(cinder);
    if (!svg || !SvgXml || !useToken) return undefined;
    if (!drawn.has(svg)) {
        if (drawn.size > 200) drawn.clear();   // a plugin that draws a new one each time
        drawn.set(svg, function PluginIcon({ size = "md", color = part("tokens").colors.INTERACTIVE_ICON_DEFAULT }) {
            const found = useToken(color), side = SIZES[size] || (typeof size === "number" ? size : SIZES.md);
            return h(SvgXml, { xml: tint(svg, found || (typeof color === "string" ? color : "gray")), width: side, height: side });
        });
    }
    return drawn.get(svg);
}

// The component of either kind, or undefined.
export const iconOf = (cinder, { name, path, svg }) => svg ? drawnIcon(cinder, svg) : ui(cinder).icon(name || (/([A-Za-z0-9]+?)(Icon)?\.svg$/.exec(path || "") || [])[1]);

// size in points; plain: the colour of an icon without one of its own; or: what to draw when neither is possible
export function Picture({ cinder, icon, size, plain, or = null }) {
    const Icon = iconOf(cinder, icon);
    if (!Icon) return or;
    const color = icon.color && hex(icon.color) !== GREY ? shade(cinder, icon.color) : plain;
    return ui(cinder).h(Icon, Object.assign({ size: icon.svg ? size : size > 20 ? "md" : "sm" }, color ? { color } : null));
}
