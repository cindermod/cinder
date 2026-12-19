/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/Link.tsx
const C = globalThis.__cinder;
const N = globalThis.__native;
export function Link({ href, disabled, onClick, style, children, ...rest }) {
    return C.h("a", {
        ...rest,
        style: { color: "var(--text-link)", ...style },
        onClick: e => { if (disabled) return; if (onClick) onClick(e); else if (href) N.openUrl?.(href); },
    }, children);
}
