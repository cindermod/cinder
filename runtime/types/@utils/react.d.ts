import type { DependencyList } from "react";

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

// ---- What Vencord has here and Cinder doesn't. Written down so that an editor says so. ----

/** @deprecated Not on Cinder. */
export const areArraysTheSame: never;
/** @deprecated Not on Cinder. */
export const isPrimitiveReactNode: never;
/** @deprecated Not on Cinder. */
export const NoopComponent: never;
/** @deprecated Not on Cinder. */
export const useCleanupEffect: never;
/** @deprecated Not on Cinder. */
export const useFluxSubscription: never;
/** @deprecated Not on Cinder. */
export const useIntersection: never;
/** @deprecated Not on Cinder. */
export const useTimer: never;
