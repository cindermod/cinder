import type { DependencyList, ReactNode } from "react";

export { LazyComponent } from "@utils/lazyReact";
export function areStatesTheSame(a: any, b: any): boolean;
export function areArraysTheSame(a: readonly any[], b: readonly any[]): boolean;
export function isPrimitiveReactNode(node: ReactNode): boolean;
/** Draws nothing. */
export function NoopComponent(props?: any): null;
/** The ms since the component came, or since deps changed. */
export function useTimer(options: { interval?: number; deps?: DependencyList }): number;
/** What to do when the component goes or deps change. */
export function useCleanupEffect(effect: () => void, deps?: DependencyList): void;
/** An event of FluxDispatcher while the component is there. */
export function useFluxSubscription(event: string, listener: (action: any) => void): void;
/** @deprecated Phoenix doesn't say what is on screen: always true. */
export function useIntersection(intersectOnly?: boolean): [ref: (element: any) => void, isIntersecting: boolean];
/** Draws the component again. */
export function useForceUpdater(): () => void;
export function useForceUpdater(withDependency: true): [value: number, update: () => void];
export interface AwaiterOptions<T> { fallbackValue: T; deps?: DependencyList; onError?(error: any): void; onSuccess?(value: T): void; }
/** What an async function gives, once it does. */
export function useAwaiter<T>(factory: () => Promise<T>): [value: T | null, error: any, pending: boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: AwaiterOptions<T>): [value: T, error: any, pending: boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: Partial<AwaiterOptions<T>>): [value: T | null, error: any, pending: boolean];
