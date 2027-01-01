/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/lazy.ts
export function makeLazy(factory, attempts = 5) {
    let tries = 0, cache;
    return () => {
        if (cache === undefined && attempts > tries++) {
            cache = factory();
            if (cache === undefined && attempts === tries) console.error("Lazy factory failed");
        }
        return cache;
    };
}

export const SYM_LAZY_GET = Symbol.for("vencord.lazy.get");
export const SYM_LAZY_CACHED = Symbol.for("vencord.lazy.cached");

// The function under the proxy has these for good, so a proxy has to answer with them.
const unconfigurable = ["arguments", "caller", "prototype"];
const handler = {};
for (const method of ["apply", "construct", "defineProperty", "deleteProperty", "getPrototypeOf", "has", "isExtensible", "preventExtensions", "set", "setPrototypeOf"])
    handler[method] = (target, ...args) => Reflect[method](target[SYM_LAZY_GET](), ...args);
handler.ownKeys = target => {
    const keys = Reflect.ownKeys(target[SYM_LAZY_GET]());
    for (const key of unconfigurable) if (!keys.includes(key)) keys.push(key);
    return keys;
};
handler.getOwnPropertyDescriptor = (target, p) => {
    if (typeof p === "string" && unconfigurable.includes(p)) return Reflect.getOwnPropertyDescriptor(target, p);
    const descriptor = Reflect.getOwnPropertyDescriptor(target[SYM_LAZY_GET](), p);
    if (descriptor) Object.defineProperty(target, p, descriptor);
    return descriptor;
};

// What is read from it at once (`const { a, b } = proxyLazy(...)` at the top of a file) is lazy too, so that nothing is
// made then. Vencord ends that with a timer; here it is the end of the code that runs now, which costs no timer.
export function proxyLazy(factory, attempts = 5, isChild = false) {
    let isSameTick = true;
    if (!isChild) Promise.resolve().then(() => { isSameTick = false; });
    let tries = 0;
    const proxyDummy = Object.assign(function () { }, {
        [SYM_LAZY_CACHED]: undefined,
        [SYM_LAZY_GET]() {
            if (!proxyDummy[SYM_LAZY_CACHED] && attempts > tries++) {
                proxyDummy[SYM_LAZY_CACHED] = factory();
                if (!proxyDummy[SYM_LAZY_CACHED] && attempts === tries) console.error("Lazy factory failed");
            }
            return proxyDummy[SYM_LAZY_CACHED];
        },
    });
    return new Proxy(proxyDummy, {
        ...handler,
        get(target, p, receiver) {
            if (p === SYM_LAZY_CACHED || p === SYM_LAZY_GET) return Reflect.get(target, p, receiver);
            if (!isChild && isSameTick) return proxyLazy(() => Reflect.get(target[SYM_LAZY_GET](), p, receiver), attempts, true);
            const lazyTarget = target[SYM_LAZY_GET]();
            if (typeof lazyTarget === "object" || typeof lazyTarget === "function") return Reflect.get(lazyTarget, p, receiver);
            throw new Error("proxyLazy called on a primitive value");
        },
    });
}
