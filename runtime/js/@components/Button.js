/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Button.tsx. Discord's button colours; sizes as padding.
const C = globalThis.__cinder;
const N = globalThis.__native;

const COLORS = {
    primary: ["#5865f2", "#ffffff"], secondary: ["#4e5058", "#ffffff"], dangerPrimary: ["#da373c", "#ffffff"],
    dangerSecondary: ["#4e5058", "#f23f43"], overlayPrimary: ["#ffffff", "#000000"], positive: ["#248046", "#ffffff"],
    link: [null, "var(--text-link)"], none: [null, null],
    // Discord's older Button.Colors / Looks
    brand: ["#5865f2", "#ffffff"], red: ["#da373c", "#ffffff"], green: ["#248046", "#ffffff"], grey: ["#4e5058", "#ffffff"],
    primaryLegacy: ["#4e5058", "#ffffff"], transparent: [null, "var(--text-default, #dbdee1)"],
};
const PADDING = { min: "2px 4px", xs: "2px 8px", small: "4px 12px", medium: "6px 16px", large: "8px 20px", iconOnly: 4 };

export function Button({ variant = "primary", color, look, size = "medium", disabled, onClick, style, children, ...rest }) {
    const [bg, fg] = COLORS[variant] ?? COLORS[color] ?? COLORS.primary;
    return C.h("div", {
        ...rest,
        style: {
            padding: PADDING[size] ?? PADDING.medium, borderRadius: 4, fontWeight: 500, fontSize: 14,
            ...(bg && look !== "link" ? { background: bg } : {}), ...(fg ? { color: fg } : {}),
            ...(disabled ? { color: "#80848e" } : {}), ...style,
        },
        onClick: disabled ? undefined : onClick,
    }, children);
}
// Discord's Button.Colors / Looks / Sizes, as Vencord's older plugins use them.
Button.Colors = { BRAND: "brand", RED: "red", GREEN: "green", PRIMARY: "primaryLegacy", TRANSPARENT: "transparent", LINK: "link", WHITE: "overlayPrimary" };
Button.Looks = { FILLED: "filled", OUTLINED: "outlined", LINK: "link", BLANK: "blank" };
Button.Sizes = { NONE: "medium", TINY: "min", SMALL: "small", MEDIUM: "medium", LARGE: "large", MIN: "min", ICON: "iconOnly" };

export function LinkButton({ href, children, ...rest }) {
    return Button({ variant: "link", ...rest, onClick: () => href && N.openUrl?.(href), children });
}
export function TextButton({ variant = "primary", style, ...rest }) {
    return Button({ variant: variant === "primary" ? "link" : variant === "danger" ? "dangerSecondary" : "none", size: "min", style, ...rest });
}
