/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/shared/debounce.ts. The timer is the caller's, as a setTimeout of its own would be: when a plugin is
// switched off, nothing of it comes later.
const C = globalThis.__cinder;
export function debounce(func, delay = 300) {
    let timeout;
    return function (...args) {
        C.timers.clear(timeout);
        timeout = C.timers.set(() => { func(...args); }, delay, { owner: C.currentOwner() });
    };
}
