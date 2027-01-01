/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/onlyOnce.ts
export function onlyOnce(f) {
    let called = false, result;
    return function onlyOnceWrapper(...args) {
        if (called) return result;
        called = true;
        return (result = f.apply(this, args));
    };
}
