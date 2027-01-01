/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/List.tsx. The mark before each item is a text here, as nothing draws list-style.
const C = globalThis.__cinder;

function list(marks, { children, style, ...rest }) {
    const items = [children].flat(Infinity).filter(item => item != null && typeof item !== "boolean");
    return C.h("div", { ...rest, style: { display: "flex", flexDirection: "column", margin: "4px 0", paddingLeft: 8, fontSize: 14, color: "var(--text-default, #dbdee1)", ...style } },
        items.map((item, i) => C.h("div", { style: { display: "flex", gap: 8 } }, C.h("div", { style: { flexShrink: 0 } }, marks(i)), C.h("div", null, item))));
}
export const OrderedList = props => list(i => `${i + 1}.`, props);
export const UnorderedList = props => list(() => "•", props);
