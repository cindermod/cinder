/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Flex.tsx
const C = globalThis.__cinder;
/** @param {{ flexDirection?: string, gap?: string | number, justifyContent?: string, alignItems?: string, flexWrap?: string, children?: any, style?: Record<string, any>, [prop: string]: any }} props */
export function Flex({ flexDirection, gap = "1em", justifyContent, alignItems, flexWrap, children, style, ...rest }) {
    return C.h("div", { ...rest, style: { display: "flex", flexDirection, gap, justifyContent, alignItems, flexWrap, ...style } }, children);
}
