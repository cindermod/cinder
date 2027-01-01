/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/Queue.ts
export class Queue {
    #queue = [];
    #promise;
    constructor(maxSize = Infinity) { this.maxSize = maxSize; }
    #next() {
        const func = this.#queue.shift();
        this.#promise = func ? Promise.resolve().then(func).finally(() => this.#next()) : undefined;
    }
    #run() { if (!this.#promise) this.#next(); }
    push(func) {
        if (this.size >= this.maxSize) this.#queue.shift();
        this.#queue.push(func);
        this.#run();
    }
    unshift(func) {
        if (this.size >= this.maxSize) this.#queue.pop();
        this.#queue.unshift(func);
        this.#run();
    }
    get size() { return this.#queue.length; }
}
