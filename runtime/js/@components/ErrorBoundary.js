/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/components/ErrorBoundary.tsx. Cinder's elements are rendered once, eagerly (function
// components are called by Cinder.h), so the boundary is a try/catch around rendering its
// children: an error is reported and nothing (noop) or a short error text is shown instead.
const C = globalThis.__cinder;

function render(children, props) {
    try {
        return typeof children === "function" ? children() : children;
    } catch (e) {
        C.report?.(`ErrorBoundary${props?.message ? ` (${props.message})` : ""}`, e);
        props?.onError?.({ error: e, props });
        return props?.noop ? null : props?.fallback ?? "Cinder: an element failed to render";
    }
}

// <ErrorBoundary noop>{children}</ErrorBoundary>. Children built by JSX are already rendered by
// the time the boundary runs, so plugins that need the catch should use ErrorBoundary.wrap.
function ErrorBoundary(props) {
    return render(props?.children, props);
}
ErrorBoundary.wrap = (Component, opts = {}) => props => render(() => C.drawsNothing?.(Component) ? null : Component(props), opts);

export default ErrorBoundary;
export { ErrorBoundary };
