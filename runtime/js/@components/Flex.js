/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Flex.tsx
const C = globalThis.__cinder;
export function Flex({ flexDirection, gap = "1em", justifyContent, alignItems, flexWrap, children, style, ...rest }) {
    return C.h("div", { ...rest, style: { display: "flex", flexDirection, gap, justifyContent, alignItems, flexWrap, ...style } }, children);
}
