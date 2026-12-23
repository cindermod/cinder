/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/shared/onceDefined.ts. Calls back when target gets the property, now or later.
export function onceDefined(target, property, callback) {
    if (property in target) return void callback(target[property]);
    Object.defineProperty(target, property, {
        set(v) {
            delete target[property];
            target[property] = v;
            callback(v);
        },
        configurable: true, enumerable: false,
    });
}
