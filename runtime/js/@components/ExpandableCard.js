/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ExpandableCard.tsx. A click on the header shows renderContent under it.
import { Card } from "@components/Card";
import { DownArrow, RightArrow } from "@components/Icons";
const C = globalThis.__cinder;
export function ExpandableSection({ children, renderContent, initialExpanded = false }) {
    const [expanded, setExpanded] = C.useState(initialExpanded);
    return C.h(Card, { style: { display: "flex", flexDirection: "column", gap: 8, padding: 12, width: "100%" } },
        C.h("div", { style: { display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center", width: "100%" }, onClick: () => setExpanded(!expanded) },
            C.h("div", {}, children), C.h(expanded ? DownArrow : RightArrow, {})),
        expanded ? C.h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } }, C.h(renderContent, {})) : null);
}
