/** What was changed and not changed back. */
export class ChangeList<T> implements Iterable<T> {
    readonly changeCount: number;
    readonly hasChanges: boolean;
    /** Adds it, or takes it out when it is in there. */
    handleChange(item: T): void;
    add(item: T): Set<T>;
    remove(item: T): boolean;
    getChanges(): IterableIterator<T>;
    [Symbol.iterator](): IterableIterator<T>;
}
