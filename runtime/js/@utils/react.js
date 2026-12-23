/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/react.tsx (the parts that make sense without React).
import { FluxDispatcher } from "@webpack/common";
export function areStatesTheSame(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => a[k] === b[k]);
}
export function areArraysTheSame(a, b) { return a === b || a.length === b.length && a.every((v, i) => Object.is(v, b[i])); }
export function isPrimitiveReactNode(node) { return ["string", "number", "bigint", "boolean", "undefined"].includes(typeof node); }
export const NoopComponent = () => null;
export { LazyComponent } from "@utils/lazyReact";
const C = globalThis.__cinder;

// A function that re-renders the component (Vencord's useForceUpdater).
export function useForceUpdater(withDep) {
    const r = C.useReducer(x => x + 1, 0);
    return withDep ? r : r[1];
}

// Vencord's useAwaiter: [value, error, pending] of an async factory, run again when deps change.
export function useAwaiter(factory, providedOpts) {
    const opts = Object.assign({ fallbackValue: null, deps: [], onError: null }, providedOpts);
    const [state, setState] = C.useState({ value: opts.fallbackValue, error: null, pending: true });
    C.useEffect(() => {
        let isAlive = true;
        if (!state.pending) setState({ ...state, pending: true });
        Promise.resolve().then(factory)
            .then(value => {
                if (!isAlive) return;
                setState({ value, error: null, pending: false });
                opts.onSuccess?.(value);
            })
            .catch(error => {
                if (!isAlive) return;
                setState({ value: null, error, pending: false });
                opts.onError?.(error);
            });
        return () => void (isAlive = false);
    }, opts.deps);
    return [state.value, state.error, state.pending];
}

// Vencord's useTimer: the milliseconds since the component came (or deps changed), every `interval`.
export function useTimer({ interval = 1000, deps = [] }) {
    const [time, setTime] = C.useState(0);
    C.useEffect(() => {
        const start = Date.now();
        setTime(0);
        const id = C.timers.set(() => setTime(Date.now() - start), interval, { every: true, owner: C.currentOwner() });
        return () => C.timers.clear(id);
    }, deps);
    return time;
}
export function useCleanupEffect(effect, deps) { C.useEffect(() => effect, deps); }
export function useFluxSubscription(event, cb) {
    const latest = C.useRef(cb);
    latest.current = cb;
    C.useEffect(() => {
        const handler = (...args) => latest.current(...args);
        FluxDispatcher.subscribe(event, handler);
        return () => FluxDispatcher.unsubscribe(event, handler);
    }, [event]);
}
// Phoenix doesn't say whether an element is on screen: all of them count as seen, which is what loads them.
export const useIntersection = () => [() => { }, true];
