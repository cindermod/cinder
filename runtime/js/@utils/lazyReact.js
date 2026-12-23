/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/lazyReact.tsx
import { makeLazy } from "@utils/lazy";

export function LazyComponent(factory, attempts = 5) {
    const get = makeLazy(factory, attempts);
    const Lazy = props => { const Component = get(); return Component ? globalThis.__cinder.h(Component, props) : null; };
    Lazy.$$vencordGetWrappedComponent = get;
    return Lazy;
}
