/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Switch.tsx. A pill with a knob; a click toggles it.
const C = globalThis.__cinder;
export function Switch({ checked, onChange, disabled, "data-click-revision": revision }) {
    const knob = C.h("div", { style: { width: 16, height: 16, borderRadius: 8, background: checked ? "#ffffff" : "var(--switch-thumb-background-default, #ffffff)" } });
    return C.h("div", {
        style: {
            display: "flex", flexDirection: "row", width: 40, height: 24, borderRadius: 12, padding: 4,
            background: checked ? (disabled ? "#3b4a8a" : "var(--switch-background-selected-default, #5865f2)")
                : `var(--slider-track-background, ${disabled ? "#3a3c42" : "#72767d"})`,
            justifyContent: checked ? "flex-end" : "flex-start",
        },
        "data-click-revision": revision,
        onClick: disabled ? undefined : () => onChange?.(!checked),
    }, checked ? [C.h("div", { style: { width: 16 } }), knob] : knob);
}
