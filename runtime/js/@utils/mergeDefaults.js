/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/mergeDefaults.ts. Fills what obj doesn't have, objects inside it too.
export function mergeDefaults(obj, defaults) {
    for (const key in defaults) {
        const v = defaults[key];
        if (v && typeof v === "object" && !Array.isArray(v)) mergeDefaults(obj[key] ??= {}, v);
        else obj[key] ??= v;
    }
    return obj;
}
