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

// A proxy of a function has to say the function's own values for these.
const unconfigurable = ["arguments", "caller", "prototype"];
const handler = {};
for (const method of ["apply", "construct", "defineProperty", "deleteProperty", "getPrototypeOf", "has", "isExtensible", "preventExtensions", "set", "setPrototypeOf"])
    handler[method] = (target, ...args) => Reflect[method](target[SYM_LAZY_GET](), ...args);
handler.ownKeys = target => [...new Set([...Reflect.ownKeys(target[SYM_LAZY_GET]()), ...unconfigurable.filter(k => Object.hasOwn(target, k))])];
handler.getOwnPropertyDescriptor = (target, p) => {
    if (unconfigurable.includes(p)) return Reflect.getOwnPropertyDescriptor(target, p);
    const descriptor = Reflect.getOwnPropertyDescriptor(target[SYM_LAZY_GET](), p);
    if (descriptor) Object.defineProperty(target, p, descriptor);
    return descriptor;
};

/**
 * A stand-in for what factory() returns, made when it is first used. What is taken from it in the same
 * go (const { meow } = proxyLazy(...)) is lazy too.
 */
export function proxyLazy(factory, attempts = 5, isChild = false) {
    let sameTick = !isChild;
    if (sameTick) Promise.resolve().then(() => { sameTick = false; });
    let tries = 0;
    const dummy = Object.assign(function () { }, {
        [SYM_LAZY_CACHED]: undefined,
        [SYM_LAZY_GET]() {
            if (!dummy[SYM_LAZY_CACHED] && attempts > tries++) {
                dummy[SYM_LAZY_CACHED] = factory();
                if (!dummy[SYM_LAZY_CACHED] && attempts === tries) console.error("Lazy factory failed");
            }
            return dummy[SYM_LAZY_CACHED];
        },
    });
    return new Proxy(dummy, {
        ...handler,
        get(target, p, receiver) {
            if (p === SYM_LAZY_CACHED || p === SYM_LAZY_GET) return Reflect.get(target, p, receiver);
            if (sameTick) return proxyLazy(() => Reflect.get(target[SYM_LAZY_GET](), p), attempts, true);
            const value = target[SYM_LAZY_GET]();
            if (value && (typeof value === "object" || typeof value === "function")) return Reflect.get(value, p);
            throw new Error("proxyLazy called on a primitive value");
        },
    });
}
