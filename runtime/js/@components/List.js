/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/List.tsx. The items are drawn one under the other, with a bullet or their number.
const C = globalThis.__cinder;
const list = mark => ({ children, style }) => C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4, ...style } },
    [].concat(children ?? []).flat(Infinity).filter(c => c != null && c !== false).map((c, i) =>
        C.h("div", { style: { display: "flex", flexDirection: "row", gap: 6 } }, C.h("span", {}, mark(i)), C.h("div", {}, c?.type === "li" ? c.props.children : c))));
export const OrderedList = list(i => `${i + 1}.`);
export const UnorderedList = list(() => "•");
