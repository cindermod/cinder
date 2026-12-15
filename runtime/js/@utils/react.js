// Vencord: src/utils/react.tsx (the parts that make sense without React).
export function areStatesTheSame(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every(k => a[k] === b[k]);
}
export const useForceUpdater = () => () => { };
