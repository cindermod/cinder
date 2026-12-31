/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ExpandableCard.tsx
import { Card } from "@components/Card";
import { DownArrow, RightArrow } from "@components/Icons";
const C = globalThis.__cinder;

export function ExpandableSection({ children, renderContent, className, initialExpanded = false }) {
    const [expanded, setExpanded] = C.useState(initialExpanded);
    return C.h(Card, { className, style: { padding: 4, color: "var(--text-default, #dbdee1)" } },
        C.h("div", {
            style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, width: "100%", padding: "8px 12px", borderRadius: 4 },
            onClick: () => setExpanded(on => !on),
        }, C.h("div", { style: { display: "flex", alignItems: "center", gap: 8 } }, children), C.h(expanded ? DownArrow : RightArrow, { width: 20, height: 20 })),
        expanded ? C.h("div", { style: { padding: "8px 12px" } }, C.h(renderContent, {})) : null);
}
