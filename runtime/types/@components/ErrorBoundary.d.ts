import type { ReactNode } from "react";

export interface ErrorBoundaryOptions {
    /** Show nothing when it fails. */
    noop?: boolean;
    /** Stands in the log when it fails. */
    message?: string;
    onError?(data: { error: unknown; props: unknown; }): void;
    /** Shown instead when it fails. */
    fallback?: ReactNode;
}
/**
 * Keeps a mistake in one component from breaking what is around it.
 * As an element it only catches when `children` is a function. Use `wrap()` for a component.
 * @example
 * const Safe = ErrorBoundary.wrap(MyList, { noop: true });
 */
declare function ErrorBoundary(props: ErrorBoundaryOptions & { children?: ReactNode | (() => ReactNode); }): ReactNode;
declare namespace ErrorBoundary {
    /** The same component, but a mistake in it is caught. */
    function wrap<Props = {}>(component: (props: Props) => ReactNode, options?: ErrorBoundaryOptions): (props: Props) => ReactNode;
}
export default ErrorBoundary;
export { ErrorBoundary };
