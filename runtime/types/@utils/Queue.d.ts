/** Runs functions one after the other, waiting for the promises they return. */
export class Queue {
    /** A full queue drops its oldest function for a new one. */
    constructor(maxSize?: number);
    maxSize: number;
    readonly size: number;
    push(func: () => unknown): void;
    /** As the next one. */
    unshift(func: () => unknown): void;
}
