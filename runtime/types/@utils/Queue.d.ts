/**
 * Does one thing after the other. Good for things you ask Discord for.
 * @example
 * const queue = new Queue();
 * queue.push(() => loadSomething());
 */
export class Queue {
    /** @param maxSize How many can wait. When it is full, `push` drops the first one and `unshift` the last. No limit if you leave it out. */
    constructor(maxSize?: number);
    readonly maxSize: number;
    /** Does it after everything else. */
    push(func: () => unknown): void;
    /** Does it next. */
    unshift(func: () => unknown): void;
    /** How many are waiting. */
    get size(): number;
}
