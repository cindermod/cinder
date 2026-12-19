/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Text.tsx (and BaseText). Sizes and weights as Vencord's classes give
// them, written as style (Cinder draws no CSS classes).
const C = globalThis.__cinder;

export const TextSizes = { xxs: 10, xs: 12, sm: 14, md: 16, lg: 20, xl: 24, xxl: 32 };
export const TextWeights = { thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800 };

export function Text({ tag = "div", size = "md", weight = "normal", defaultColor = true, style, children, ...rest }) {
    return C.h(tag, {
        ...rest,
        style: {
            fontSize: TextSizes[size] ?? 16, fontWeight: TextWeights[weight] ?? 400,
            ...(defaultColor ? { color: "var(--text-default, #dbdee1)" } : {}), ...style,
        },
    }, children);
}
export const BaseText = Text;
