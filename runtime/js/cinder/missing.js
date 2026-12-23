// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What a Vencord plugin can import and Phoenix has nothing for. A plugin loads with it, the first use
// is said in the log (once per thing and session, by its name), and it does nothing: a part of a plugin
// can be useless here, but never look as if it had worked.
const told = new Set();
export function notHere(what, instead = "") {
    if (told.has(what)) return;
    told.add(what);
    console.warn(`${what}: not available on Phoenix${instead && `, ${instead}`}`);
}
// A component that draws nothing.
export const noComponent = (what, instead) => () => { notHere(what, instead); return null; };
// A function that does nothing and returns `value`.
export const noFunction = (what, value, instead) => () => { notHere(what, instead); return value; };
// An action somebody may wait for: it fails, so that nobody takes it for done.
export const noAction = (what, instead) => () => { notHere(what, instead); return Promise.reject(new Error(`${what}: not available on Phoenix`)); };
// A store with nothing in it: every get... and is... answers undefined. inventory: all of them (the finders of
// @webpack must not take one for what they look for).
export const inventory = new Set();
export function noStore(name) {
    const base = { addChangeListener() { }, removeChangeListener() { }, emitChange() { }, getName: () => name };
    const store = new Proxy(base, {
        get: (t, k) => k in t || typeof k === "symbol" || k === "then" ? t[k] : /^(get|is|has|use|can)[A-Z]/.test(k) ? noFunction(`${name}.${k}`) : void notHere(`${name}.${k}`),
    });
    inventory.add(store);
    return store;
}
