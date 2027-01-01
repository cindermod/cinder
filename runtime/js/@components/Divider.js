/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Divider.tsx
const C = globalThis.__cinder;
export function Divider({ style, ...rest }) {
    return C.h("div", { ...rest, style: { height: 1, width: "100%", flexShrink: 0, background: "var(--background-modifier-accent, #3f4147)", ...style } });
}
