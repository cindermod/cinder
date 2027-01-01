/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Button.tsx. Discord's button colours; sizes as padding.
const C = globalThis.__cinder;

// A kind of Discord's buttons in the theme on screen; behind each name what it is where the theme can't be read.
const kind = (name, bg, text, hover) => ({
    bg: `var(--control-${name}-background-default, ${bg})`, text: `var(--control-${name}-text-default, ${text})`,
    hover: `var(--control-${name}-background-hover, ${hover})`,
});
// off: its text when it is disabled, where grey can't be read on the button's colour.
const PRIMARY = { ...kind("primary", "#5865f2", "#ffffff", "#4752c4"), off: "#ffffff99" }, SECONDARY = kind("secondary", "#4e5058", "#ffffff", "#6d6f78");
const DANGER = { ...kind("critical-primary", "#da373c", "#ffffff", "#a12d2f"), off: "#ffffff99" };
const POSITIVE = { ...kind("connected", "#248046", "#ffffff", "#1a6334"), off: "#ffffff99" };
// Links and buttons without a background have no other look under the mouse (Discord underlines a
// link instead, which Phoenix's text cannot do here).
const KINDS = {
    primary: PRIMARY, secondary: SECONDARY, dangerPrimary: DANGER, positive: POSITIVE,
    dangerSecondary: kind("critical-secondary", "#4e5058", "#f23f43", "#6d6f78"),
    overlayPrimary: { ...kind("overlay-primary", "#ffffff", "#000000", "#e3e5e8"), off: "#00000099" },
    link: { text: "var(--text-link)" }, none: {},
    // Discord's older Button.Colors / Looks
    brand: PRIMARY, red: DANGER, green: POSITIVE, grey: SECONDARY, primaryLegacy: SECONDARY,
    transparent: { text: "var(--text-default, #dbdee1)" },
};
const PADDING = { min: "2px 4px", xs: "2px 8px", small: "4px 12px", medium: "6px 16px", large: "8px 20px", iconOnly: 4 };

/** @param {{ variant?: string, color?: string, look?: string, size?: string, disabled?: boolean, onClick?: (e: any) => void, style?: Record<string, any>, children?: any, [prop: string]: any }} props */
export function Button({ variant = "primary", color, look, size = "medium", disabled, onClick, style, children, ...rest }) {
    const { bg, text, off, hover: over } = KINDS[variant] ?? KINDS[color] ?? PRIMARY;
    // Not over a background the plugin chose itself.
    const filled = bg && look !== "link" && !(style?.background ?? style?.backgroundColor);
    const hover = filled && !disabled ? over : undefined;
    return C.h("div", {
        ...rest,
        style: {
            // The text is in the middle where the button is as wide as its window, as Discord's is.
            textAlign: "center",
            padding: PADDING[size] ?? PADDING.medium, borderRadius: 4, fontWeight: 500, fontSize: 14,
            ...(bg && look !== "link" ? { background: bg } : {}), ...(text ? { color: text } : {}),
            ...(disabled ? { color: filled && off || "var(--icon-muted, #80848e)" } : {}), ...style,
        },
        onClick: disabled ? undefined : onClick,
        hoverBackground: hover,
    }, children);
}
// Discord's Button.Colors / Looks / Sizes, as Vencord's older plugins use them.
Button.Colors = { BRAND: "brand", RED: "red", GREEN: "green", PRIMARY: "primaryLegacy", TRANSPARENT: "transparent", LINK: "link", WHITE: "overlayPrimary" };
Button.Looks = { FILLED: "filled", OUTLINED: "outlined", LINK: "link", BLANK: "blank" };
Button.Sizes = { NONE: "medium", TINY: "min", SMALL: "small", MEDIUM: "medium", LARGE: "large", MIN: "min", ICON: "iconOnly" };

export function LinkButton({ href, children, ...rest }) {
    return Button({ variant: "link", ...rest, onClick: () => href && globalThis.__cinder.openUrl(href), children });
}
export function TextButton({ variant = "primary", style, ...rest }) {
    return Button({ variant: variant === "primary" ? "link" : variant === "danger" ? "dangerSecondary" : "none", size: "min", style, ...rest });
}
