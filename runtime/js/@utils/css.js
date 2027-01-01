/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/css.ts
export const classNameToSelector = (name, prefix = "") => name.split(" ").map(n => `.${prefix}${n}`).join("");

export const classNameFactory = (prefix = "") => (...args) => {
    const names = new Set();
    for (const arg of args) {
        if (arg && typeof arg === "string") names.add(arg);
        else if (Array.isArray(arg)) for (const name of arg) names.add(name);
        else if (arg && typeof arg === "object") for (const [name, on] of Object.entries(arg)) if (on) names.add(name);
    }
    return Array.from(names, name => prefix + name).join(" ");
};

// There is no page to put a <style> into, so this is only an object to write into: nothing reads it.
export const createAndAppendStyle = id => ({ id, textContent: "", disabled: false, dataset: {}, remove() { } });
