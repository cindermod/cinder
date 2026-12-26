/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/CodeBlock.tsx (no highlighting: the code is shown as it is).
const C = globalThis.__cinder;
export function CodeBlock({ content = "", lang, style }) {
    return C.h("div", { style: { background: "var(--background-code, #1e1f22)", borderRadius: 4, padding: 8, ...style } }, C.h("code", {}, content));
}
export function InlineCode({ children, style }) {
    return C.h("code", { style: { background: "var(--background-code, #1e1f22)", padding: "0 4px", borderRadius: 3, ...style } }, children);
}
