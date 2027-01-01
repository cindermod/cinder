/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Equicord: src/components/Notice.tsx. Its styles are written as style, as Cinder draws no CSS classes.
import { InfoIcon, WarningIcon } from "@components/Icons";
const C = globalThis.__cinder;

export const NoticeVariants = ["info", "warning", "danger", "positive"];
const circle = d => props => C.h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", ...props }, C.h("path", { fill: "currentColor", fillRule: "evenodd", d }));
const LOOKS = {
    info: ["info", "#1f3547", "#4fa3e0", InfoIcon],
    warning: ["warning", "#3b3426", "#f0b232", WarningIcon],
    danger: ["critical", "#3d2629", "#f23f43", circle("M12 23a11 11 0 1 0 0-22 11 11 0 0 0 0 22Zm4.7-15.7a1 1 0 0 0-1.4 0L12 10.58l-3.3-3.3a1 1 0 0 0-1.4 1.42L10.58 12l-3.3 3.3a1 1 0 1 0 1.42 1.4L12 13.42l3.3 3.3a1 1 0 0 0 1.4-1.42L13.42 12l3.3-3.3a1 1 0 0 0 0-1.4Z")],
    positive: ["positive", "#263b2c", "#23a55a", circle("M12 23a11 11 0 1 0 0-22 11 11 0 0 0 0 22Zm5.7-13.3a1 1 0 0 0-1.4-1.4L10 14.58l-2.3-2.3a1 1 0 0 0-1.4 1.42l3 3a1 1 0 0 0 1.4 0l7-7Z")],
};

export function Notice({ children, variant = "info", icon, action, hidden = false, style, ...rest }) {
    if (hidden) return null;
    const [name, bg, color, own] = LOOKS[variant] ?? LOOKS.info;
    return C.h("div", {
        ...rest,
        style: { display: "flex", alignItems: "center", gap: 8, width: "100%", padding: 8, borderRadius: 8, background: `var(--background-feedback-mod-${name}, ${bg})`, ...style },
    },
        C.h("div", { style: { flexShrink: 0, color: `var(--icon-feedback-${name}, ${color})` } }, C.h(icon ?? own, { width: 20, height: 20 })),
        C.h("div", { style: { fontSize: 14, fontWeight: 500, color: "var(--text-default, #dbdee1)" } }, children),
        action && C.h("div", { style: { flexShrink: 0, marginLeft: 8 } }, action));
}
Notice.Info = props => Notice({ variant: "info", ...props });
Notice.Warning = props => Notice({ variant: "warning", ...props });
Notice.Danger = props => Notice({ variant: "danger", ...props });
Notice.Positive = props => Notice({ variant: "positive", ...props });
