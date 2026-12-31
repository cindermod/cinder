import type { ComponentType } from "react";

export type LazyComponentWrapper<C> = C & { $$vencordGetWrappedComponent(): C; };
/** A component that is only made when it is first drawn. */
export function LazyComponent<T extends object = any>(factory: () => ComponentType<T>, attempts?: number): LazyComponentWrapper<ComponentType<T>>;
