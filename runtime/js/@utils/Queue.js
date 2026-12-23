/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/Queue.ts. Runs functions one after the other, waiting for the promises they return.
const C = globalThis.__cinder;

export class Queue {
    #queue = [];
    #running = false;

    // A full queue drops its oldest function for a new one.
    constructor(maxSize = Infinity) { this.maxSize = maxSize; }

    #next() {
        const task = this.#queue.shift();
        this.#running = !!task;
        if (!task) return;
        // As the plugin that added it (js/cinder.js "owners").
        Promise.resolve().then(() => C.runAs(task.owner, task.func))
            .catch(e => C.runAs(task.owner, C.report, undefined, "queue", e))
            .then(() => this.#next());
    }
    push(func) {
        if (this.size >= this.maxSize) this.#queue.shift();
        this.#queue.push({ func, owner: C.currentOwner() });
        if (!this.#running) this.#next();
    }
    unshift(func) {
        if (this.size >= this.maxSize) this.#queue.pop();
        this.#queue.unshift({ func, owner: C.currentOwner() });
        if (!this.#running) this.#next();
    }
    get size() { return this.#queue.length; }
}
