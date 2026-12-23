/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/utils/css.ts. The class names are made as there; Phoenix has no CSS, so they style nothing
// (inline `style` does: writing-plugins.md, "Elements in Phoenix's UI").
import { notHere } from "cinder/missing";

export const classNameToSelector = (name, prefix = "") => name.split(" ").map(n => `.${prefix}${n}`).join("");
export const classNameFactory = (prefix = "") => (...args) => {
    const names = new Set();
    for (const arg of args) {
        if (arg && typeof arg === "string") names.add(arg);
        else if (Array.isArray(arg)) arg.forEach(name => names.add(name));
        else if (arg && typeof arg === "object") for (const [name, on] of Object.entries(arg)) if (on) names.add(name);
    }
    return Array.from(names, name => prefix + name).join(" ");
};
export function createAndAppendStyle(id) {
    notHere("CSS", "use inline styles");
    return { id, textContent: "", remove() { } };
}
