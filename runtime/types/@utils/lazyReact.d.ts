import type { ComponentType, ReactNode } from "react";

/** A component that is made when it is first drawn. */
export function LazyComponent<P extends object = any>(factory: () => ComponentType<P>, attempts?: number): (props: P) => ReactNode;
