import type { DependencyList, ReactNode } from "react";

export { LazyComponent } from "./lazyReact";

/** Have the two the same values? Looks one level deep. */
export function areStatesTheSame(a: unknown, b: unknown): boolean;
/** A function that draws the component again. */
export function useForceUpdater(): () => void;
/** With `true` also a number that changes each time, for lists of dependencies. */
export function useForceUpdater(withDep: true): [unknown, () => void];
export interface AwaiterOptions<T> {
    /** The value until there is one; `null` if you leave it out. */
    fallbackValue: T;
    /** Asks again when one of these changes. */
    deps?: DependencyList;
    onError?(error: any): void;
    onSuccess?(value: T): void;
}
/**
 * Waits for something in a component. Gives the value, the error, and whether it is still on its way.
 * @example
 * const [user, error, pending] = useAwaiter(() => UserUtils.getUser(id));
 */
export function useAwaiter<T>(factory: () => Promise<T>): [T | null, any, boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: Omit<AwaiterOptions<T>, "fallbackValue"> & { fallbackValue?: undefined; }): [T | null, any, boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: AwaiterOptions<T>): [T, any, boolean];
/** A component that draws nothing. */
export function NoopComponent(): null;
/** Do the two lists have the same values in the same places? */
export function areArraysTheSame(a: readonly unknown[], b: readonly unknown[]): boolean;
/** A text, a number, `true`, `false` or `undefined`, so not an element, a list or `null`. */
export function isPrimitiveReactNode(node: ReactNode): boolean;
/**
 * How long the component has been there, in milliseconds. Draws it again each time that changes.
 * @param options `interval`: how often, 1000 if you leave it out and 50 at least. It starts again when one of `deps` changes.
 */
export function useTimer(options?: { interval?: number; deps?: DependencyList; }): number;
/** From Equicord: how long ago `initialTime` was, in milliseconds. Draws the component again each time that changes. */
export function useFixedTimer(options?: { interval?: number; initialTime?: number; }): number;
/** Runs `effect` when the component goes, or when one of `deps` changes. */
export function useCleanupEffect(effect: () => void, deps?: DependencyList): void;
/** Calls you for an event as long as the component is there. */
export function useFluxSubscription(event: string, callback: (...args: any[]) => void): void;

// ---- What Vencord has here and Cinder doesn't. Written down so that an editor says so. ----

/** @deprecated Not on Cinder. */
export const useIntersection: never;
