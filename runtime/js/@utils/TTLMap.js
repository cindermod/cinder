/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/TTLMap.ts. A Map whose entries go away after expiryMs. The timers are the plugin's
// that set them.
const C = globalThis.__cinder;
export class TTLMap extends Map {
    #timers = new Map();
    #onExpire;
    constructor(expiryMs, onExpire) { super(); this.expiryMs = expiryMs; this.#onExpire = onExpire; }
    #forget(key) { C.timers.clear(this.#timers.get(key)); this.#timers.delete(key); }
    set(key, value) {
        this.#forget(key);
        this.#timers.set(key, C.timers.set(() => { this.delete(key); this.#onExpire?.(key, value); }, this.expiryMs, { owner: C.currentOwner() }));
        return super.set(key, value);
    }
    delete(key) { this.#forget(key); return super.delete(key); }
    clear() { for (const key of [...this.#timers.keys()]) this.#forget(key); super.clear(); }
}
