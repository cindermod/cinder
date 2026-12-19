/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Grid.tsx. Cinder has no CSS grid: the children are laid out in rows of
// `columns`.
const C = globalThis.__cinder;
export function Grid({ columns = 1, gap, children, style, ...rest }) {
    const kids = [].concat(children ?? []).flat(Infinity).filter(k => k != null && k !== false);
    const rows = [];
    for (let i = 0; i < kids.length; i += columns) {
        rows.push(C.h("div", { style: { display: "flex", flexDirection: "row", gap: gap ?? 8 } }, kids.slice(i, i + columns)));
    }
    return C.h("div", { ...rest, style: { display: "flex", flexDirection: "column", gap: gap ?? 8, ...style } }, rows);
}
