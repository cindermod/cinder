/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/lazyReact.tsx
import { makeLazy } from "@utils/lazy";
const C = globalThis.__cinder;

const NoopComponent = () => null;
export function LazyComponent(factory, attempts = 5) {
    const get = makeLazy(factory, attempts);
    const LazyComponent = props => C.h(get() ?? NoopComponent, props);
    LazyComponent.$$vencordGetWrappedComponent = get;
    return LazyComponent;
}
