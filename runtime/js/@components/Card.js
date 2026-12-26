/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Card.tsx
const C = globalThis.__cinder;
const BG = {
    normal: "var(--card-secondary-bg, #2b2d31)", warning: "var(--background-feedback-mod-warning, #3b3426)", danger: "var(--background-feedback-mod-critical, #3d2629)",
    success: "var(--background-feedback-mod-positive, #263b2c)", brand: "var(--message-highlight-background-default, #2c2f4d)",
};
/** @param {{ variant?: string, defaultPadding?: boolean, children?: any, style?: Record<string, any>, [prop: string]: any }} props */
export function Card({ variant = "normal", defaultPadding, children, style, ...rest }) {
    return C.h("div", { ...rest, style: { background: BG[variant] ?? BG.normal, borderRadius: 8, ...(defaultPadding ? { padding: 16 } : {}), ...style } }, children);
}
