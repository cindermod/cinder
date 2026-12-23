/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/ChangeList.ts
export class ChangeList {
    #set = new Set();
    get changeCount() { return this.#set.size; }
    get hasChanges() { return this.changeCount > 0; }
    handleChange(item) { if (!this.#set.delete(item)) this.#set.add(item); }
    add(item) { return this.#set.add(item); }
    remove(item) { return this.#set.delete(item); }
    getChanges() { return this.#set.values(); }
    [Symbol.iterator]() { return this.getChanges(); }
}
