/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/FormSwitch.tsx. The title and the switch share a row; the description
// goes under them (Phoenix's text does not shrink beside a fixed-size box, so a long description
// next to the switch would push it out).
import { Span } from "@components/Span";
import { Switch } from "@components/Switch";
const C = globalThis.__cinder;
/** @param {{ onChange?: (value: boolean) => void, title?: any, value?: boolean, description?: any, disabled?: boolean, hideBorder?: boolean, "data-click-revision"?: number }} props */
export function FormSwitch({ onChange, title, value, description, disabled, hideBorder, "data-click-revision": revision }) {
    return C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4, width: "100%" } },
        C.h("div", { style: { display: "flex", flexDirection: "row", justifyContent: "space-between", alignItems: "center", width: "100%" } },
            Span({ size: "md", weight: "medium", children: title }),
            Switch({ checked: value, onChange, disabled, "data-click-revision": revision })),
        description ? Span({ size: "sm", weight: "normal", style: { color: "var(--text-muted)" }, children: description }) : null,
        hideBorder ? null : C.h("div", { style: { height: 1, width: "100%", marginTop: 8, background: "var(--background-modifier-accent, #3f4147)" } }));
}
