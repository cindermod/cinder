import type { ReactNode } from "react";

export interface ErrorBoundaryProps {
    children?: ReactNode | (() => ReactNode);
    /** Shows nothing instead. */
    noop?: boolean;
    fallback?: ReactNode;
    /** For the log: what it was. */
    message?: string;
    onError?(data: { error: unknown; props: any }): void;
}
/** Elements in it are made already when it runs: use ErrorBoundary.wrap to catch a component's errors. */
export function ErrorBoundary(props: ErrorBoundaryProps): ReactNode;
export namespace ErrorBoundary {
    function wrap<P>(component: (props: P) => ReactNode, options?: Omit<ErrorBoundaryProps, "children">): (props: P) => ReactNode;
}
export default ErrorBoundary;
