// Colours of plugins. cinder.js turns Discord's CSS variables into the colours of its dark theme. Here they
// become what they mean again, so that a light theme gets light colours.
import { ui } from "./ui.js";

export const hex = n => (n >>> 0).toString(16).padStart(8, "0");
const TEXT = { dbdee1ff: "text-default", ffffffff: "text-strong", f2f3f5ff: "text-strong", b5bac1ff: "text-subtle", "949ba4ff": "text-muted",
    "4e5058ff": "text-muted", "00a8fcff": "text-link", fa777cff: "text-feedback-critical", da373cff: "text-feedback-critical", "23a55aff": "text-feedback-positive", f0b232ff: "text-feedback-warning" };
// The name of the text colour it means, or undefined.
export const textColor = n => TEXT[hex(n)];
// The same as Discord's components take it: one of its tokens, or the colour itself.
export function shade(cinder, n) {
    const name = textColor(n);
    return name && ui(cinder).part("tokens").colors[name.toUpperCase().replace(/-/g, "_")] || `#${hex(n)}`;
}
