import type { DependencyList } from "react";

export function areStatesTheSame(a: any, b: any): boolean;
/** Draws the component again. */
export function useForceUpdater(): () => void;
export function useForceUpdater(withDependency: true): [value: number, update: () => void];
export interface AwaiterOptions<T> { fallbackValue: T; deps?: DependencyList; onError?(error: any): void; onSuccess?(value: T): void; }
/** What an async function gives, once it does. */
export function useAwaiter<T>(factory: () => Promise<T>): [value: T | null, error: any, pending: boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: AwaiterOptions<T>): [value: T, error: any, pending: boolean];
export function useAwaiter<T>(factory: () => Promise<T>, options: Partial<AwaiterOptions<T>>): [value: T | null, error: any, pending: boolean];
